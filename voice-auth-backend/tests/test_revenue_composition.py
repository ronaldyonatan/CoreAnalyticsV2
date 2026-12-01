import unittest
from unittest.mock import Mock, call, patch

from flask import Flask
from requests import Timeout

from app.routes import revenue_composition_api as api


def beam_row(healthcare, revenue):
    row = {
        "HealthcareID": healthcare, "HealthcareName": f"Healthcare {healthcare}",
        "IsTotal": "0", "Year1": "2022", "Year2": 2023, "Year3": 2024,
        "AsOfPeriod": "2024-11",
    }
    for i in range(1, 4):
        row.update({
            f"Y{i}_PP": str(revenue), f"Y{i}_B2B": "-2", f"Y{i}_BPJS": "4",
            f"Y{i}_Total": str(revenue + 2), f"Y{i}_PP_Pct": "45.20",
            f"Y{i}_B2B_Pct": "-4", f"Y{i}_BPJS_Pct": "8",
        })
    return row


class RevenueCompositionTests(unittest.TestCase):
    def setUp(self):
        app = Flask(__name__)
        app.register_blueprint(api.revenue_composition_bp)
        self.client = app.test_client()
        self.client.set_cookie(api.SESSION_COOKIE, "pg.test")
        self.url = "/api/dashboards/revenue-composition"
        for mock in (
            patch.object(api, "pg_password_enabled", return_value=True),
            patch.object(api, "password_backend"),
            patch.dict("os.environ", {"CORE_REVENUE_COMPOSITION_HEALTHCARE_SCOPE": '{"u1":["A01","B01"]}'}),
        ):
            mock.start()
            self.addCleanup(mock.stop)
        session = patch.object(api, "current_session", return_value={"user_id": "u1"})
        self.session = session.start()
        self.addCleanup(session.stop)
        access = patch.object(api, "get_user_access_profile", return_value={
            "menus": [{"menu_code": "REVENUE_COMPOSITION", "route_key": "revenue_composition"}],
        })
        self.access = access.start()
        self.addCleanup(access.stop)
        beam = patch.object(api.core_api, "revenue_composition", side_effect=self.valid_beam)
        self.beam = beam.start()
        self.addCleanup(beam.stop)

    def valid_beam(self, healthcare, period):
        return {"data": [
            beam_row(healthcare, 10 if healthcare == "A01" else 30),
            {"IsTotal": "1", "Y3_Total": "90000000"},
        ]}

    def test_authorized_total_recomputes_contributions_and_excludes_beam_totals(self):
        response = self.client.get(self.url, query_string={"period": "2024-11"})
        self.assertEqual(response.status_code, 200)
        data = response.json
        self.assertEqual(data["years"], [2022, 2023, 2024])
        self.assertEqual(data["rows"][0]["years"][2]["contributions"]["PP"], "45.20")
        self.assertEqual(data["rows"][0]["years"][2]["values"]["B2B"], "-2")
        self.assertEqual(data["total"][2]["total"], "44")
        self.assertEqual(data["total"][2]["values"]["PP"], "40")
        self.assertAlmostEqual(float(data["total"][2]["contributions"]["PP"]), 40 / 44 * 100)
        self.assertCountEqual(self.beam.call_args_list, [
            call("A01", "2024-11"), call("B01", "2024-11"),
        ])
        self.assertIn("no-store", response.headers["Cache-Control"])

    def test_no_session_or_menu_means_no_beam_request(self):
        self.session.return_value = None
        self.assertEqual(self.client.get(self.url).status_code, 401)
        self.session.return_value = {"user_id": "u1"}
        self.access.return_value = {"menus": []}
        self.assertEqual(self.client.get(self.url).status_code, 403)
        self.beam.assert_not_called()

    def test_missing_scope_unapproved_healthcare_and_future_period_are_denied(self):
        self.assertEqual(self.client.get(self.url, query_string={"healthcare_id": "C01"}).status_code, 403)
        self.assertEqual(self.client.get(self.url, query_string={"period": "9999-01"}).status_code, 400)
        with patch.dict("os.environ", {"CORE_REVENUE_COMPOSITION_HEALTHCARE_SCOPE": "{}"}):
            self.assertEqual(self.client.get(self.url).status_code, 403)
        self.beam.assert_not_called()

    def test_scoped_request_rejects_unexpected_detail(self):
        self.beam.side_effect = None
        self.beam.return_value = {"data": [beam_row("B01", 17)]}
        response = self.client.get(self.url, query_string={"period": "2024-11", "healthcare_id": "A01"})
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("Healthcare B01", response.get_data(as_text=True))
        self.beam.assert_called_once_with("A01", "2024-11")

    def test_zero_total_has_no_contributions(self):
        self.beam.side_effect = None
        self.beam.return_value = {"data": [beam_row("A01", -2)]}
        response = self.client.get(self.url, query_string={"period": "2024-11", "healthcare_id": "A01"})
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json["total"][2]["contributions"]["PP"])
        self.assertIsNone(response.json["rows"][0]["years"][2]["contributions"]["PP"])

    def test_upstream_timeout_has_a_specific_response(self):
        self.beam.side_effect = Timeout()
        response = self.client.get(self.url, query_string={"period": "2024-11", "healthcare_id": "A01"})
        self.assertEqual(response.status_code, 504)
        self.assertIn("timed out", response.json["message"])

    def test_client_retries_only_reported_database_connection_errors(self):
        from app.clients.core_api_client import CoreApiClient, CoreApiError

        failed = Mock(ok=False, status_code=500)
        failed.json.return_value = {"error": "database connection error"}
        success = Mock(ok=True, status_code=200)
        success.json.return_value = {"data": []}
        client = CoreApiClient()
        with patch("app.clients.core_api_client.time.sleep") as sleep, patch.object(
            client.session, "post", side_effect=[failed, failed, success]
        ) as post:
            self.assertEqual(client.revenue_composition("A01", "2024-11"), {"data": []})
            self.assertEqual(post.call_count, 3)
            self.assertEqual(sleep.call_count, 2)

        failed.json.return_value = {"error": "another error"}
        with patch.object(client.session, "post", return_value=failed) as post:
            with self.assertRaises(CoreApiError):
                client.revenue_composition("A01", "2024-11")
            post.assert_called_once()

    def test_client_uses_existing_endpoint_with_legacy_fields(self):
        from app.clients.core_api_client import CoreApiClient
        client = CoreApiClient()
        with patch.object(client.session, "post") as post:
            post.return_value.ok = True
            post.return_value.json.return_value = {"data": []}
            client.revenue_composition("A01", "2024-11")
            self.assertEqual(post.call_args.kwargs["json"], {
                "Mode": "RevenueComposition", "HealthcareID": "A01", "Periode": "2024-11",
            })
            self.assertEqual(post.call_args.args[0], client.url)


if __name__ == "__main__":
    unittest.main()
