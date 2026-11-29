"""Tests for the simple reminder/to-do agent and CRUD API."""

import unittest

from fastapi.testclient import TestClient

from app.main import app
from tests.fakes import patch_db, run

SIGNUP = {"name": "Ada Lovelace", "email": "ada@example.com", "password": "password123"}
FOREIGN = {"name": "Bob", "email": "bob@example.com", "password": "password123"}


class RemindersApiTestCase(unittest.TestCase):
    def setUp(self):
        self.db = patch_db(self)
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.user_id, self.headers = self._signup(SIGNUP)

    def _signup(self, signup):
        self.client.post("/auth/signup", json=signup)
        token = self.client.post(
            "/auth/login", json={"email": signup["email"], "password": signup["password"]}
        ).json()["access_token"]
        user = run(self.db.user.find_unique({"email": signup["email"].strip().lower()}))
        return user.id, {"Authorization": f"Bearer {token}"}

    def test_parse_create_reminder_never_auto_saves(self):
        resp = self.client.post(
            "/reminders/parse",
            json={"text": "Remind me to take medicine at 9 PM", "timezone": "Asia/Kolkata"},
            headers=self.headers,
        )
        self.assertEqual(resp.status_code, 200)
        body = resp.json()
        self.assertEqual(body["intent"], "create_reminder")
        self.assertTrue(body["draft"]["needs_confirmation"])
        self.assertEqual(body["draft"]["title"], "Take medicine")
        self.assertIsNotNone(body["draft"]["due_at"])
        self.assertEqual(len(self.db.reminder.records), 0)

    def test_parse_todo_list_complete_delete_and_ambiguous(self):
        todo = self.client.post(
            "/reminders/parse",
            json={"text": "Add milk to my shopping list"},
            headers=self.headers,
        ).json()
        self.assertEqual(todo["intent"], "create_todo")
        self.assertEqual(todo["draft"]["title"], "Milk")

        lst = self.client.post(
            "/reminders/parse",
            json={"text": "What are my reminders?"},
            headers=self.headers,
        ).json()
        self.assertEqual(lst["intent"], "list_reminders")

        comp = self.client.post(
            "/reminders/parse",
            json={"text": "Mark medicine reminder as done"},
            headers=self.headers,
        ).json()
        self.assertEqual(comp["intent"], "complete_reminder")
        self.assertEqual(comp["draft"]["target_query"], "Medicine")

        dele = self.client.post(
            "/reminders/parse",
            json={"text": "Delete milk reminder"},
            headers=self.headers,
        ).json()
        self.assertEqual(dele["intent"], "delete_reminder")
        self.assertEqual(dele["draft"]["target_query"], "Milk")

        ambig = self.client.post(
            "/reminders/parse",
            json={"text": "Remind me to call mom tomorrow morning"},
            headers=self.headers,
        ).json()
        self.assertIsNotNone(ambig["clarification_question"])

    def test_crud_and_ownership_isolation(self):
        created = self.client.post(
            "/reminders",
            json={"title": "Take medicine", "notes": "After dinner", "source": "assistant"},
            headers=self.headers,
        )
        self.assertEqual(created.status_code, 201)
        rem_id = created.json()["id"]
        self.assertEqual(created.json()["status"], "open")

        listed = self.client.get("/reminders?status=open", headers=self.headers)
        self.assertEqual(listed.status_code, 200)
        self.assertEqual(len(listed.json()["items"]), 1)

        patched = self.client.patch(
            f"/reminders/{rem_id}",
            json={"status": "completed"},
            headers=self.headers,
        )
        self.assertEqual(patched.status_code, 200)
        self.assertEqual(patched.json()["status"], "completed")
        self.assertIsNotNone(patched.json()["completed_at"])

        _, foreign_headers = self._signup(FOREIGN)
        self.assertEqual(
            self.client.patch(
                f"/reminders/{rem_id}",
                json={"title": "Hacked"},
                headers=foreign_headers,
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.delete(f"/reminders/{rem_id}", headers=foreign_headers).status_code,
            404,
        )
        self.assertEqual(
            self.client.get("/reminders", headers=foreign_headers).json()["items"],
            [],
        )

        deleted = self.client.delete(f"/reminders/{rem_id}", headers=self.headers)
        self.assertEqual(deleted.status_code, 204)
        self.assertEqual(
            self.client.get("/reminders", headers=self.headers).json()["items"],
            [],
        )

    def test_requires_auth(self):
        self.assertEqual(self.client.get("/reminders").status_code, 401)
        self.assertEqual(
            self.client.post("/reminders/parse", json={"text": "Buy milk"}).status_code,
            401,
        )

    def test_llm_parse_and_fallback(self):
        from unittest.mock import AsyncMock, MagicMock, patch

        fake_resp = MagicMock()
        fake_resp.raise_for_status = MagicMock()
        fake_resp.json.return_value = {
            "choices": [
                {
                    "message": {
                        "content": (
                            '{"intent":"create_reminder","title":"Call doctor",'
                            '"notes":"Bring lab report","due_at":"2026-11-30T10:00:00+05:30",'
                            '"target_query":null,'
                            '"confirmation_text":"Create reminder: Call doctor tomorrow at 10:00 AM?",'
                            '"clarification_question":null}'
                        )
                    }
                }
            ]
        }
        mock_client = MagicMock()
        mock_client.__aenter__ = AsyncMock(return_value=mock_client)
        mock_client.__aexit__ = AsyncMock(return_value=False)
        mock_client.post = AsyncMock(return_value=fake_resp)

        with (
            patch.dict("os.environ", {"REMINDER_LLM_API_KEY": "xai-test-key"}),
            patch("app.core.reminders_agent.httpx.AsyncClient", return_value=mock_client),
        ):
            resp = self.client.post(
                "/reminders/parse",
                json={"text": "Remind me to call doctor tomorrow at 10am", "timezone": "Asia/Kolkata"},
                headers=self.headers,
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            self.assertEqual(body["intent"], "create_reminder")
            self.assertEqual(body["draft"]["title"], "Call doctor")
            self.assertEqual(body["draft"]["notes"], "Bring lab report")
            self.assertTrue(body["draft"]["needs_confirmation"])

        # Falls back cleanly to rule-based parser if LLM call fails.
        mock_client.post = AsyncMock(side_effect=RuntimeError("network down"))
        with (
            patch.dict("os.environ", {"REMINDER_LLM_API_KEY": "xai-test-key"}),
            patch("app.core.reminders_agent.httpx.AsyncClient", return_value=mock_client),
        ):
            resp = self.client.post(
                "/reminders/parse",
                json={"text": "Add milk to my shopping list"},
                headers=self.headers,
            )
            self.assertEqual(resp.status_code, 200)
            self.assertEqual(resp.json()["intent"], "create_todo")
            self.assertEqual(resp.json()["draft"]["title"], "Milk")
