"""Shared helpers for Claude calls used by the trial-matching pipeline."""

import json
import os
import re
import time

import anthropic

client = anthropic.AsyncAnthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))

# Cheap, fast model for screening and criteria parsing; stronger model for
# per-criterion clinical judgement.
FAST_MODEL = "claude-haiku-5-5"
JUDGE_MODEL = "claude-sonnet-4-6"


class LLMError(Exception):
    pass


class Usage:
    """Accumulates token usage and latency per model across a pipeline run."""

    def __init__(self):
        self.by_model: dict[str, dict] = {}
        self.errors: list[str] = []

    def add(self, model: str, input_tokens: int, output_tokens: int, seconds: float):
        m = self.by_model.setdefault(model, {"calls": 0, "input_tokens": 0, "output_tokens": 0, "seconds": 0.0})
        m["calls"] += 1
        m["input_tokens"] += input_tokens
        m["output_tokens"] += output_tokens
        m["seconds"] = round(m["seconds"] + seconds, 2)

    def to_dict(self) -> dict:
        return self.by_model


async def call_json(
    *,
    model: str,
    system: str,
    prompt: str,
    max_tokens: int,
    usage: Usage,
    effort: str | None = None,
):
    """Call Claude and parse a JSON response. Raises LLMError on refusal or bad JSON."""
    kwargs: dict = {}
    if effort and model == FAST_MODEL:
        # output_config isn't a named argument in the pinned SDK version.
        kwargs["extra_body"] = {"output_config": {"effort": effort}}

    start = time.monotonic()
    try:
        message = await client.messages.create(
            model=model,
            max_tokens=max_tokens,
            system=system,
            messages=[{"role": "user", "content": prompt}],
            **kwargs,
        )
    except anthropic.RateLimitError as e:
        usage.errors.append("Claude API rate limit reached")
        raise LLMError("Claude API rate limit reached") from e
    except anthropic.APIStatusError as e:
        msg = f"Claude API error {e.status_code}: {getattr(e, 'message', e)}"
        usage.errors.append(msg)
        raise LLMError(msg) from e
    except anthropic.APIConnectionError as e:
        usage.errors.append("Could not reach the Claude API")
        raise LLMError("Could not reach the Claude API") from e
    usage.add(model, message.usage.input_tokens, message.usage.output_tokens, time.monotonic() - start)

    if message.stop_reason == "refusal":
        raise LLMError("Model declined the request")
    if message.stop_reason == "max_tokens":
        raise LLMError("Response was cut off (max_tokens)")

    # Responses may start with a thinking block; only text blocks carry the answer.
    raw = "".join(getattr(b, "text", "") for b in message.content if getattr(b, "type", "") == "text").strip()
    raw = re.sub(r"^```(?:json)?\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)
    try:
        return json.loads(raw)
    except json.JSONDecodeError as e:
        raise LLMError(f"Could not parse model output as JSON: {e}") from e
