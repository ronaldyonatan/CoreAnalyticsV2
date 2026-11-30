import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import pyarrow as pa
import pyarrow.parquet as pq

from chart_aggregate_duckdb import aggregate_parquet
from chart_calculated_columns import compile_expression


class CalculatedColumnsTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        pq.write_table(pa.table({
            "GuarantorID": ["BPJS", "PRIBADI", "B2B", "PRIBADI"],
            "Region": ["A", "A", "A", "B"],
            "Amount": [2, 3, 5, 100],
        }), self.root / "part.parquet")
        self.spec = {
            "dimension": "Category",
            "measure": "Adjusted Amount",
            "aggregation": "sum",
            "sort": "dimension_asc",
            "filters": [],
            "custom_columns": [
                {"name": "Category", "type": "text", "sql":
                    "CASE WHEN GuarantorID = 'BPJS' THEN 'BPJS' "
                    "WHEN GuarantorID = 'PRIBADI' THEN 'PP' ELSE 'INSURANCE' END"},
                {"name": "Adjusted Amount", "type": "number", "sql": '"Amount" * 2'},
            ],
        }

    def test_calculated_dimension_measure_filter_and_row_access(self):
        self.spec["filters"] = [{"column": "Category", "operator": "neq", "value": "BPJS"}]
        result = aggregate_parquet(self.root, self.spec, {"column": "Region", "values": ["A"]})
        self.assertEqual(result["rows"], [
            {"dimension": "INSURANCE", "series": None, "value": 10.0},
            {"dimension": "PP", "series": None, "value": 6.0},
        ])

    def test_only_dataset_columns_and_scalar_operations_are_available(self):
        for expression in (
            "(SELECT Amount FROM source)",
            "read_parquet('untrusted')",
            "Amount; SELECT 1",
            "Amount), 1 --",
            "Amount + Unknown",
            "SUM(Amount)",
        ):
            with self.subTest(expression=expression), self.assertRaisesRegex(ValueError, "CHART_CUSTOM_SQL_INVALID"):
                compile_expression(expression, ["Amount"])

    def test_invalid_expression_and_duplicate_alias_are_rejected(self):
        self.spec["custom_columns"][0]["sql"] = "CASE WHEN Amount THEN"
        with self.assertRaisesRegex(ValueError, "CHART_CUSTOM_SQL_INVALID"):
            aggregate_parquet(self.root, self.spec)
        self.spec["custom_columns"][0].update(name="amount", sql="Amount")
        with self.assertRaisesRegex(ValueError, "CHART_CUSTOM_SQL_INVALID"):
            aggregate_parquet(self.root, self.spec)
