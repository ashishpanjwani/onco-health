"""Shared helpers for every Claude call in the app (one model, one request shape)."""

import json
import os
import re
import time

import anthropic

client = anthropic.AsyncAnthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))
sync_client = anthropic.Anthropic(api_key=os.environ.get("ANTHROPIC_API_KEY"))

# One model for everything: Claude Haiku 5.5 ($0.10 / $0.50 per million input/output tokens,
# about 30x cheaper than Sonnet 4.6). The two names stay so each call site says what it's for.
MODEL = "claude-haiku-5-5"
FAST_MODEL = MODEL    # screening, criteria parsing
JUDGE_MODEL = MODEL   # per-criterion judgement, extraction, visit prep

# These are structured extraction tasks, so thinking is turned off (Haiku 5.5 allows that at its
# default effort): no thinking tokens, faster replies, same shape as the previous model's.
# If the API ever rejects that setting, calls retry once without it and stop sending it.
_thinking_off = True


def _body(effort: str | None) -> dict:
    body: dict = {}
    if _thinking_off:
        body["thinking"] = {"type": "disabled"}
    if effort:
        body["output_config"] = {"effort": effort}
    return body


def _thinking_rejected(e: anthropic.BadRequestError) -> bool:
    global _thinking_off
    if _thinking_off and "thinking" in str(getattr(e, "message", e)).lower():
        _thinking_off = False
        return True
    return False


def response_text(message) -> str:
    """The answer text. Replies can contain thinking blocks; only text blocks carry the answer."""
    return "".join(getattr(b, "text", "") for b in message.content if getattr(b, "type", "") == "text").strip()


def create_text(*, system: str | None, prompt: str, max_tokens: int, effort: str | None = None) -> str:
    """Synchronous call returning the reply text (extraction, visit prep, evaluator)."""
    kwargs: dict = {"system": system} if system else {}
    for _ in range(2):
        try:
            message = sync_client.messages.create(
                model=MODEL, max_tokens=max_tokens, messages=[{"role": "user", "content": prompt}],
                extra_body=_body(effort), **kwargs,
            )
            return response_text(message)
        except anthropic.BadRequestError as e:
            if not _thinking_rejected(e):
                raise
    raise LLMError("Claude API rejected the request")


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
    start = time.monotonic()
    try:
        try:
            message = await client.messages.create(
                model=model, max_tokens=max_tokens, system=system,
                messages=[{"role": "user", "content": prompt}],
                extra_body=_body(effort),  # thinking / output_config aren't named arguments in the pinned SDK
            )
        except anthropic.BadRequestError as e:
            if not _thinking_rejected(e):
                raise
            message = await client.messages.create(
                model=model, max_tokens=max_tokens, system=system,
                messages=[{"role": "user", "content": prompt}], extra_body=_body(effort),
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

    raw = response_text(message)
    raw = re.sub(r"^```(?:json)?\s*", "", raw)
    raw = re.sub(r"\s*```$", "", raw)
    try:
        return json.loads(raw)
    except json.JSONDecodeError as e:
        raise LLMError(f"Could not parse model output as JSON: {e}") from e
