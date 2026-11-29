import io
import os
import time
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

from fastapi.testclient import TestClient
from PIL import Image as PILImage
from PIL import ImageFilter

from app.api import ask as ask_module
from app.core import inference
from app.main import app
from tests.fakes import patch_db, patch_storage

SIGNUP = {"name": "Ada Lovelace", "email": "Ada@Example.com", "password": "password123"}


def png_bytes(image=None):
    buffer = io.BytesIO()
    (image or PILImage.new("RGB", (4, 4), color="red")).save(buffer, format="PNG")
    return buffer.getvalue()


def blurry_image():
    image = PILImage.new("L", (256, 256))
    pixels = image.load()
    for y in range(256):
        for x in range(256):
            pixels[x, y] = 255 if ((x // 32) + (y // 32)) % 2 == 0 else 0
    return image.filter(ImageFilter.GaussianBlur(3)).convert("RGB")


class FakeService:
    model_version = "fake-1.0"

    def __init__(self, result="A red car.", error=None, delay=0.0):
        self.result = result
        self.error = error
        self.delay = delay
        self.calls = []

    def answer(self, image, question):
        self.calls.append((image, question))
        if self.delay:
            time.sleep(self.delay)
        if self.error:
            raise self.error
        return self.result


class AskApiTestCase(unittest.TestCase):
    def setUp(self):
        self.db = patch_db(self)
        patch_storage(self)
        self.service = FakeService()

        async def echo(answer, question=None):
            return answer

        for patcher in (
            patch.object(ask_module, "get_inference_service", return_value=self.service),
            patch.object(ask_module, "rewrite_answer", new=echo),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def auth_header(self, signup=None):
        self.client.post("/auth/signup", json=signup or SIGNUP)
        token = self.client.post(
            "/auth/login",
            json={"email": (signup or SIGNUP)["email"], "password": (signup or SIGNUP)["password"]},
        ).json()["access_token"]
        return {"Authorization": f"Bearer {token}"}

    def upload(self, headers=None, image=None):
        res = self.client.post(
            "/images",
            files={"file": ("photo.png", png_bytes(image), "image/png")},
            headers=headers if headers is not None else self.auth_header(),
        )
        assert res.status_code == 201, res.text
        return res.json()["id"]

    def ask(self, image_id, question="What is in the photo?", headers=None, mode="custom"):
        body = {"image_id": image_id, "mode": mode}
        if question is not None:
            body["question"] = question
        return self.client.post(
            "/ask",
            json=body,
            headers=headers if headers is not None else self.auth_header(),
        )


class TestAsk(AskApiTestCase):
    def test_returns_answer_and_model_version(self):
        res = self.ask(self.upload())
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["answer"], "A red car.")
        self.assertEqual(body["model_version"], "fake-1.0")
        self.assertTrue(body["entry_id"])
        self.assertTrue(body["created_at"])

    def test_passes_pil_image_and_question_to_service(self):
        self.ask(self.upload(), question="Is the light on?")
        image, question = self.service.calls[0]
        self.assertIsInstance(image, PILImage.Image)
        self.assertEqual(question, "Is the light on?")

    def test_cleans_markdown_from_answer(self):
        self.service.result = "**A red car.**"
        res = self.ask(self.upload())
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["answer"], "A red car.")

    def test_rewritten_answer_is_used(self):
        async def fake_rewrite(answer, question):
            self.assertEqual(question, "What is this?")
            return "A red car is parked on the right."

        with patch.object(ask_module, "rewrite_answer", new=fake_rewrite):
            res = self.ask(self.upload(), question="What is this?")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["answer"], "A red car is parked on the right.")
        self.assertEqual(res.json()["model_version"], "fake-1.0")

    def test_followup_prompt_keeps_context_without_none(self):
        headers = self.auth_header()
        image_id = self.upload(headers)
        first = self.client.post(
            "/ask",
            json={"image_id": image_id, "question": "What is this?", "mode": "custom"},
            headers=headers,
        )
        conversation_id = first.json()["conversation_id"]
        self.client.post(
            "/ask",
            json={
                "image_id": image_id,
                "question": "What about the left?",
                "mode": "custom",
                "conversation_id": conversation_id,
            },
            headers=headers,
        )
        prompt = self.service.calls[-1][1]
        self.assertIn("User: What is this?", prompt)
        self.assertIn("Current question: What about the left?", prompt)
        self.assertNotIn("None", prompt)

    def test_followup_stays_out_of_history(self):
        headers = self.auth_header()
        image_id = self.upload(headers)
        first = self.client.post(
            "/ask",
            json={"image_id": image_id, "question": "What is this?", "mode": "custom"},
            headers=headers,
        ).json()
        conversation_id = first["conversation_id"]

        followup = self.client.post(
            "/ask",
            json={
                "image_id": image_id,
                "question": "What about the left?",
                "mode": "custom",
                "conversation_id": conversation_id,
            },
            headers=headers,
        )
        self.assertEqual(followup.status_code, 200)

        items = self.client.get("/history", headers=headers).json()["items"]
        self.assertEqual([item["id"] for item in items], [first["entry_id"]])
        detail = self.client.get(f"/conversations/{conversation_id}", headers=headers).json()
        self.assertEqual(len(detail["messages"]), 4)

    def test_persists_the_exchange_to_history(self):
        image_id = self.upload()
        entry_id = self.ask(image_id, question="How many wheels?").json()["entry_id"]
        res = self.client.get("/history", headers=self.auth_header())
        self.assertEqual(res.status_code, 200)
        item = res.json()["items"][0]
        self.assertEqual(item["id"], entry_id)
        self.assertEqual(item["image_id"], image_id)
        self.assertEqual(item["question"], "How many wheels?")
        self.assertEqual(item["answer"], "A red car.")
        self.assertEqual(item["image_url"], f"/images/{image_id}")
        self.assertEqual(item["model_version"], "fake-1.0")

    def test_requires_authentication(self):
        res = self.client.post("/ask", json={"image_id": "x", "question": "hi"})
        self.assertEqual(res.status_code, 401)

    def test_unknown_image_is_404(self):
        res = self.ask("img_does_not_exist")
        self.assertEqual(res.status_code, 404)
        self.assertEqual(res.json()["detail"], "Image not found.")

    def test_foreign_image_is_404_with_the_same_body_as_unknown(self):
        foreign_image = self.upload(headers=self.auth_header(SIGNUP | {"email": "bob@example.com"}))
        unknown = self.ask("img_does_not_exist").json()
        foreign = self.ask(foreign_image).json()
        self.assertEqual(foreign, unknown)

    def test_missing_stored_bytes_is_404_and_says_to_reupload(self):
        from app.core.storage import get_storage

        image_id = self.upload()
        storage_key = self.db.image.records[image_id].storageKey
        get_storage().delete(storage_key)
        res = self.ask(image_id)
        self.assertEqual(res.status_code, 404)
        self.assertEqual(
            res.json()["detail"], "This image is no longer available. Please upload it again."
        )

    def test_corrupt_stored_bytes_is_404(self):
        image_id = self.upload()
        junk_store = SimpleNamespace(read=lambda key: b"not an image")
        with patch.object(ask_module, "get_storage", return_value=junk_store):
            res = self.ask(image_id)
        self.assertEqual(res.status_code, 404)
        self.assertEqual(
            res.json()["detail"], "This image is no longer available. Please upload it again."
        )

    def test_dark_image_gets_camera_guidance_before_inference(self):
        image_id = self.upload(image=PILImage.new("RGB", (128, 128), color="black"))
        res = self.ask(image_id)
        self.assertEqual(res.status_code, 422)
        self.assertIn("too dark", res.json()["detail"])
        self.assertEqual(self.service.calls, [])
        self.assertEqual(
            self.client.get("/history", headers=self.auth_header()).json()["items"], []
        )

    def test_blurry_image_gets_camera_guidance_before_inference(self):
        res = self.ask(self.upload(image=blurry_image()))
        self.assertEqual(res.status_code, 422)
        self.assertIn("too blurry", res.json()["detail"])
        self.assertEqual(self.service.calls, [])

    def test_sharp_image_reaches_the_model(self):
        image = PILImage.new("L", (256, 256))
        pixels = image.load()
        for y in range(256):
            for x in range(256):
                pixels[x, y] = 255 if ((x // 32) + (y // 32)) % 2 == 0 else 0
        res = self.ask(self.upload(image=image.convert("RGB")))
        self.assertEqual(res.status_code, 200)
        self.assertEqual(len(self.service.calls), 1)

    def test_blank_question_uses_describe_mode(self):
        res = self.ask(self.upload(), question="   ")
        self.assertEqual(res.status_code, 200)
        self.assertIsNone(self.service.calls[0][1])

    def test_old_clients_without_mode_keep_custom_behavior(self):
        image_id = self.upload()
        res = self.client.post(
            "/ask",
            json={"image_id": image_id, "question": "Legacy question"},
            headers=self.auth_header(),
        )
        self.assertEqual(res.status_code, 200)
        self.assertEqual(self.service.calls[0][1], "Legacy question")

    def test_describe_mode_uses_describe_prompt_even_with_question(self):
        res = self.ask(self.upload(), question="ignored", mode="describe")
        self.assertEqual(res.status_code, 200)
        self.assertIsNone(self.service.calls[0][1])
        item = self.client.get("/history", headers=self.auth_header()).json()["items"][0]
        self.assertEqual(item["question"], "Describe this photo.")

    def test_read_text_mode_uses_server_prompt(self):
        res = self.ask(self.upload(), question=None, mode="read_text")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            self.service.calls[0][1],
            "Read all visible text in the image. Preserve important numbers and labels. "
            "If text is unclear, say what is unclear.",
        )

    def test_read_label_mode_uses_server_prompt(self):
        res = self.ask(self.upload(), question=None, mode="read_label")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            self.service.calls[0][1],
            "Read medicine/product label details carefully: name, dosage, expiry, warnings. "
            "Do not guess unclear text.",
        )

    def test_find_object_mode_puts_target_in_server_prompt(self):
        image_id = self.upload()
        res = self.ask(image_id, question="  my keys  ", mode="find_object")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(
            self.service.calls[0][1],
            "Look for: my keys. Tell the user whether it is visible, where it is using "
            "clock-face or left/right, and how close it appears. If not visible, say so clearly.",
        )
        entry_id = res.json()["entry_id"]
        item = next(
            item
            for item in self.client.get("/history", headers=self.auth_header()).json()["items"]
            if item["id"] == entry_id
        )
        self.assertEqual(item["question"], "my keys")

    def test_find_object_without_target_is_422(self):
        res = self.ask(self.upload(), question=None, mode="find_object")
        self.assertEqual(res.status_code, 422)
        self.assertEqual(res.json()["detail"], "Please tell me what to look for.")
        self.assertEqual(self.service.calls, [])

    def test_find_object_prompt_over_limit_is_422(self):
        res = self.ask(self.upload(), question="a" * 480, mode="find_object")
        self.assertEqual(res.status_code, 422)
        self.assertEqual(self.service.calls, [])

    def test_unknown_mode_is_422(self):
        res = self.ask(self.upload(), mode="translate")
        self.assertEqual(res.status_code, 422)

    def test_rejects_too_long_question_with_422(self):
        res = self.ask(self.upload(), question="a" * (inference.MAX_QUESTION_CHARS + 1))
        self.assertEqual(res.status_code, 422)

    def test_rejects_missing_image_id_with_422(self):
        headers = self.auth_header()
        self.assertEqual(
            self.client.post("/ask", json={"question": "hi"}, headers=headers).status_code, 422
        )

    def test_model_unavailable_is_503(self):
        with (
            patch.object(
                ask_module,
                "get_inference_service",
                side_effect=RuntimeError("checkpoint missing"),
            ),
            self.assertLogs("asksight.api", level="ERROR") as logs,
        ):
            res = self.ask(self.upload())
        self.assertEqual(res.status_code, 503)
        self.assertEqual(res.json()["detail"], ask_module.MODEL_UNAVAILABLE)
        self.assertIn("checkpoint missing", "\n".join(logs.output))

    def test_remote_inference_failure_is_503(self):
        self.service.error = inference.InferenceUnavailable("space down")
        res = self.ask(self.upload())
        self.assertEqual(res.status_code, 503)
        self.assertEqual(res.json()["detail"], ask_module.MODEL_UNAVAILABLE)

    def test_slow_model_is_504(self):
        self.service.delay = 0.2
        with patch.object(ask_module, "ASK_TIMEOUT_SECONDS", 0.01):
            res = self.ask(self.upload())
        self.assertEqual(res.status_code, 504)
        self.assertEqual(res.json()["detail"], ask_module.ASK_TOO_SLOW)

    def test_service_value_error_is_422(self):
        self.service.error = ValueError("question not answerable")
        res = self.ask(self.upload())
        self.assertEqual(res.status_code, 422)
        self.assertEqual(res.json()["detail"], "question not answerable")

    def test_logs_phase_timings_without_any_content(self):
        image_id = self.upload()
        with self.assertLogs("asksight.api", level="INFO") as logs:
            self.ask(image_id, question="What does the letter say?")
        joined = "\n".join(logs.output)
        self.assertIn("ask_timings", joined)
        self.assertIn("inference_ms", joined)
        self.assertNotIn("What does the letter say?", joined)

    def test_persistence_failure_is_500_without_logging_content(self):
        image_id = self.upload()
        broken = AsyncMock(side_effect=RuntimeError("db down"))
        with (
            patch.object(self.db.historyentry, "create", broken),
            self.assertLogs("asksight.api", level="ERROR") as logs,
        ):
            res = self.ask(image_id, question="What does the letter say?")
        self.assertEqual(res.status_code, 500)
        self.assertEqual(res.json()["detail"], ask_module.NOT_SAVED)
        self.assertEqual(res.json()["answer"], self.service.result)
        self.assertEqual(res.json()["model_version"], self.service.model_version)
        joined = "\n".join(logs.output)
        self.assertIn("history_persist_failed", joined)
        self.assertIn(image_id, joined)
        self.assertNotIn("What does the letter say?", joined)


class TestGetInferenceService(unittest.TestCase):
    def setUp(self):
        self.addCleanup(inference.clear_cache)
        inference.clear_cache()

    def test_defaults_to_mock_without_checkpoint(self):
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop(inference.MODEL_CHECKPOINT_ENV, None)
            inference.clear_cache()
            self.assertEqual(inference.get_inference_service().model_version, "mock-0.0.0")

    def test_missing_model_package_raises_clear_error(self):
        with (
            patch.dict(os.environ, {inference.MODEL_CHECKPOINT_ENV: "checkpoints/v0.1"}),
            patch.object(inference.importlib, "import_module", side_effect=ImportError("gone")),
            self.assertRaises(RuntimeError) as ctx,
        ):
            inference.get_inference_service()
        message = str(ctx.exception)
        self.assertIn(inference.MODEL_CHECKPOINT_ENV, message)
        self.assertIn("pip install -e model", message)

    def test_checkpoint_path_is_passed_to_the_model_service(self):
        service = SimpleNamespace(model_version="checkpoint-v1")
        model_package = SimpleNamespace(LocalInferenceService=Mock(return_value=service))
        with (
            patch.dict(os.environ, {inference.MODEL_CHECKPOINT_ENV: "checkpoints/v1"}),
            patch.object(
                inference.importlib, "import_module", return_value=model_package
            ) as imported,
        ):
            self.assertIs(inference.get_inference_service(), service)
        imported.assert_called_once_with("asksight_model")
        model_package.LocalInferenceService.assert_called_once_with(checkpoint_dir="checkpoints/v1")

    def test_failed_load_is_cached_and_reported_without_retrying(self):
        with (
            patch.dict(os.environ, {inference.MODEL_CHECKPOINT_ENV: "checkpoints/v1"}),
            patch.object(
                inference.importlib, "import_module", side_effect=OSError("no weights")
            ) as imported,
        ):
            with self.assertRaises(RuntimeError) as ctx:
                inference.get_inference_service()
            with self.assertRaises(RuntimeError):
                inference.get_inference_service()
        self.assertEqual(imported.call_count, 1)
        self.assertIn("no weights", str(ctx.exception))
        service, error = inference.inference_status()
        self.assertIsNone(service)
        self.assertIs(error, ctx.exception)


if __name__ == "__main__":
    unittest.main()
