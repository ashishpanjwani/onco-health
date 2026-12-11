"""Offline tests for the shared Claude helper: reply parsing and the thinking-setting fallback."""

import asyncio
import unittest
from types import SimpleNamespace
from unittest import mock

import anthropic
import httpx

from agents import llm


def reply(*blocks, stop="end_turn"):
    return SimpleNamespace(
        content=[SimpleNamespace(type=t, text=x) for t, x in blocks],
        stop_reason=stop,
        usage=SimpleNamespace(input_tokens=10, output_tokens=5),
    )


def bad_request(msg):
    req = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
    return anthropic.BadRequestError(msg, response=httpx.Response(400, request=req), body=None)


class LLMHelperTest(unittest.TestCase):
    def setUp(self):
        llm._thinking_off = True

    def test_text_ignores_thinking_blocks(self):
        self.assertEqual(llm.response_text(reply(("thinking", ""), ("text", " 0.7 "))), "0.7")

    def test_sync_sends_haiku_with_thinking_off(self):
        with mock.patch.object(llm.sync_client.messages, "create", return_value=reply(("text", "ok"))) as create:
            self.assertEqual(llm.create_text(system="s", prompt="p", max_tokens=10), "ok")
        kw = create.call_args.kwargs
        self.assertEqual(kw["model"], "claude-haiku-5-5")
        self.assertEqual(kw["extra_body"], {"thinking": {"type": "disabled"}})

    def test_sync_retries_without_thinking_if_rejected(self):
        calls = [bad_request("thinking.type: disabled is not supported"), reply(("text", "ok"))]
        with mock.patch.object(llm.sync_client.messages, "create", side_effect=calls) as create:
            self.assertEqual(llm.create_text(system=None, prompt="p", max_tokens=10), "ok")
        self.assertEqual(create.call_args_list[1].kwargs["extra_body"], {})
        self.assertFalse(llm._thinking_off)

    def test_other_bad_requests_still_raise(self):
        with mock.patch.object(llm.sync_client.messages, "create", side_effect=bad_request("credit balance is too low")):
            with self.assertRaises(anthropic.BadRequestError):
                llm.create_text(system=None, prompt="p", max_tokens=10)
        self.assertTrue(llm._thinking_off)

    def test_async_json_with_effort(self):
        async def run():
            with mock.patch.object(llm.client.messages, "create", new=mock.AsyncMock(return_value=reply(("text", '```json\n{"a": 1}\n```')))) as create:
                out = await llm.call_json(model=llm.FAST_MODEL, system="s", prompt="p", max_tokens=50, usage=llm.Usage(), effort="low")
            return out, create.call_args.kwargs
        out, kw = asyncio.run(run())
        self.assertEqual(out, {"a": 1})
        self.assertEqual(kw["extra_body"], {"thinking": {"type": "disabled"}, "output_config": {"effort": "low"}})


if __name__ == "__main__":
    unittest.main()
