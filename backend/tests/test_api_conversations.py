"""Tests for /conversations list, detail, and delete endpoints."""

import unittest

from fastapi.testclient import TestClient

from app.main import app
from tests.fakes import patch_db, run

SIGNUP = {"name": "Ada Lovelace", "email": "ada@example.com", "password": "password123"}
FOREIGN = {"name": "Bob", "email": "bob@example.com", "password": "password123"}


class ConversationsApiTestCase(unittest.TestCase):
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

    def test_list_detail_delete_and_ownership(self):
        conv = run(
            self.db.conversation.create(
                {"ownerId": self.user_id, "imageId": "img1", "title": "What is this?"}
            )
        )
        run(
            self.db.message.create(
                {
                    "conversationId": conv.id,
                    "ownerId": self.user_id,
                    "role": "user",
                    "content": "What is this?",
                }
            )
        )
        run(
            self.db.message.create(
                {
                    "conversationId": conv.id,
                    "ownerId": self.user_id,
                    "role": "assistant",
                    "content": "A medicine bottle.",
                    "modelVersion": "test-model",
                }
            )
        )
        chat_entry = run(
            self.db.historyentry.create(
                {
                    "ownerId": self.user_id,
                    "imageId": "img1",
                    "question": "What is this?",
                    "answer": "A medicine bottle.",
                    "modelVersion": "test-model",
                }
            )
        )
        other_entry = run(
            self.db.historyentry.create(
                {
                    "ownerId": self.user_id,
                    "imageId": "img1",
                    "question": "A separate question.",
                    "answer": "A separate answer.",
                    "modelVersion": "test-model",
                }
            )
        )

        listed = self.client.get("/conversations", headers=self.headers)
        self.assertEqual(listed.status_code, 200)
        items = listed.json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["id"], conv.id)
        self.assertEqual(items[0]["message_count"], 2)

        detail = self.client.get(f"/conversations/{conv.id}", headers=self.headers)
        self.assertEqual(detail.status_code, 200)
        self.assertEqual(len(detail.json()["messages"]), 2)

        _, foreign_headers = self._signup(FOREIGN)
        self.assertEqual(
            self.client.get(f"/conversations/{conv.id}", headers=foreign_headers).status_code,
            404,
        )
        self.assertEqual(
            self.client.delete(f"/conversations/{conv.id}", headers=foreign_headers).status_code,
            404,
        )

        deleted = self.client.delete(f"/conversations/{conv.id}", headers=self.headers)
        self.assertEqual(deleted.status_code, 204)
        self.assertEqual(
            self.client.get("/conversations", headers=self.headers).json()["items"],
            [],
        )
        remaining = run(self.db.historyentry.find_many())
        self.assertEqual([entry.id for entry in remaining], [other_entry.id])
        self.assertNotIn(chat_entry.id, [entry.id for entry in remaining])
