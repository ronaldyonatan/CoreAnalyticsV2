import unittest
from datetime import datetime, timezone
from historical_window_schedule import daily_window,current_month_window,next_daily,next_weekly,historical_month,weekly_cycle
class ScheduleTests(unittest.TestCase):
 def test_daily_wib_uses_three_calendar_days_inclusive(self):
  self.assertEqual(daily_window(datetime(2026,12,15,18,tzinfo=timezone.utc)),{'start':'2026-12-14','end_exclusive':'2026-12-17'})
 def test_next_daily_and_weekly_are_strictly_after(self):
  self.assertEqual(next_daily(datetime.fromisoformat('2026-12-16T01:00:00+07:00')).isoformat(),'2026-12-17T01:00:00+07:00')
  self.assertEqual(next_weekly(datetime.fromisoformat('2026-12-20T02:00:00+07:00')).isoformat(),'2026-12-27T02:00:00+07:00')
 def test_twelve_month_cycle_is_anchored_without_gaps(self):
  windows=[historical_month('2026-12-01',i) for i in range(12)]
  self.assertEqual(windows[0]['start'],'2025-12-01');self.assertEqual(windows[-1]['end_exclusive'],'2026-12-01')
  for a,b in zip(windows,windows[1:]):self.assertEqual(a['end_exclusive'],b['start'])
 def test_current_month_is_included_through_today(self):
  self.assertEqual(current_month_window(datetime.fromisoformat('2026-12-20T02:00:00+07:00')),{'start':'2026-12-01','end_exclusive':'2026-12-21'})
 def test_weekly_cycle_freezes_12_months_and_current_month(self):
  plan=weekly_cycle(datetime.fromisoformat('2027-01-03T02:00:00+07:00'))
  self.assertEqual(plan['anchor'],'2027-01-01')
  self.assertEqual(len(plan['windows']),13)
  self.assertEqual(plan['windows'][0]['start'],'2026-01-01')
  self.assertEqual(plan['windows'][-1]['end_exclusive'],'2027-01-04')
  for a,b in zip(plan['windows'],plan['windows'][1:]):self.assertEqual(a['end_exclusive'],b['start'])
 def test_naive_time_and_invalid_cycle_are_rejected(self):
  with self.assertRaisesRegex(ValueError,'AWARE_TIME'):daily_window(datetime(2026,12,16))
  with self.assertRaisesRegex(ValueError,'CYCLE_INVALID'):historical_month('2026-12-02',0)
  with self.assertRaisesRegex(ValueError,'CYCLE_INVALID'):historical_month('2026-12-01',12)
if __name__=='__main__':unittest.main()
