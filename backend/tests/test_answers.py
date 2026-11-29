"""Answer normalization applied before answers reach history and TTS."""

import os
import unittest
from unittest.mock import patch

import httpx

from app.core.answers import normalize_answer, rewrite_answer


class TestNormalizeAnswer(unittest.TestCase):
    def test_strips_markdown_but_keeps_content(self):
        raw = "### Exit\n- **A red car** at 2 o'clock\nRead [the label](https://example.com)"
        self.assertEqual(
            normalize_answer(raw),
            "Exit\nA red car at 2 o'clock\nRead the label.",
        )

    def test_capitalizes_and_punctuates_spoken_text(self):
        self.assertEqual(normalize_answer("the label says `EXIT`"), "The label says EXIT.")

    def test_keeps_numbers_and_clock_directions_untouched(self):
        raw = "Obstacle at 2 o'clock.  Take 5 mg after dinner"
        self.assertEqual(
            normalize_answer(raw),
            "Obstacle at 2 o'clock. Take 5 mg after dinner.",
        )


class TestRewriteAnswer(unittest.IsolatedAsyncioTestCase):
    async def test_polishes_with_llm_and_cleans_its_output(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.assertEqual(request.url.path, "/api/v1/chat/completions")
            self.assertEqual(request.headers["Authorization"], "Bearer test-key")
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": "**the EXIT sign** is on the left"}}]},
            )

        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "test-key"}):
            result = await rewrite_answer(
                "exit sign left", "What is on the left?", transport=httpx.MockTransport(handler)
            )
        self.assertEqual(result, "The EXIT sign is on the left.")

    async def test_no_key_keeps_answer_and_makes_no_request(self):
        def handler(request: httpx.Request) -> httpx.Response:
            self.fail("rewrite should not call the LLM without a key")

        with patch.dict(os.environ, {"OPENROUTER_API_KEY": ""}):
            result = await rewrite_answer("A red car.", transport=httpx.MockTransport(handler))
        self.assertEqual(result, "A red car.")

    async def test_llm_failure_keeps_original_answer(self):
        def handler(request: httpx.Request) -> httpx.Response:
            return httpx.Response(500)

        with patch.dict(os.environ, {"OPENROUTER_API_KEY": "test-key"}):
            result = await rewrite_answer("A red car.", transport=httpx.MockTransport(handler))
        self.assertEqual(result, "A red car.")
