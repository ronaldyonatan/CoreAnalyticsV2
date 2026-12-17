"""Pure WIB schedule calculations; does not create or activate jobs.

A caller must persist the cycle anchor and advance its index atomically only
when a monthly historical scan completes successfully.
"""
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

WIB=ZoneInfo('Asia/Jakarta')


def _instant(value):
    if not isinstance(value,datetime) or value.tzinfo is None or value.utcoffset() is None:
        raise ValueError('SCHEDULE_AWARE_TIME_REQUIRED')
    return value.astimezone(WIB)


def daily_window(run_at, days=3):
    now=_instant(run_at)
    if type(days) is not int or not 1 <= days <= 366:
        raise ValueError('SCHEDULE_DAYS_INVALID')
    end=now.date()+timedelta(days=1)
    return {'start':(end-timedelta(days=days)).isoformat(),'end_exclusive':end.isoformat()}


def current_month_window(run_at):
    """Include earlier days in the current month, outside the daily window."""
    now=_instant(run_at)
    return {'start':now.date().replace(day=1).isoformat(),
            'end_exclusive':(now.date()+timedelta(days=1)).isoformat()}


def next_daily(after):
    now=_instant(after)
    result=datetime.combine(now.date(),time(1),WIB)
    if result <= now: result+=timedelta(days=1)
    return result


def next_weekly(after):
    now=_instant(after)
    result=datetime.combine(now.date()+timedelta(days=(6-now.weekday())%7),time(2),WIB)
    if result <= now: result+=timedelta(days=7)
    return result


def _month_add(value, count):
    index=value.year*12+value.month-1+count
    year,month=divmod(index,12)
    if not 1 <= year <= 9999: raise ValueError('SCHEDULE_MONTH_INVALID')
    return date(year,month+1,1)


def historical_month(cycle_end_exclusive, index, months=12):
    try:
        if not isinstance(cycle_end_exclusive,str): raise ValueError()
        end=date.fromisoformat(cycle_end_exclusive)
        if end.isoformat()!=cycle_end_exclusive or end.day!=1: raise ValueError()
    except ValueError:
        raise ValueError('SCHEDULE_CYCLE_INVALID') from None
    if type(months) is not int or not 1 <= months <= 120 or type(index) is not int or not 0 <= index < months:
        raise ValueError('SCHEDULE_CYCLE_INVALID')
    start=_month_add(end,index-months)
    return {'start':start.isoformat(),'end_exclusive':_month_add(start,1).isoformat(),'index':index,'months':months}


def weekly_cycle(run_at):
    """Freeze the coverage of a weekly run at its scheduled WIB instant.

    A caller must persist this plan with the job; recomputing it on retry
    after a month boundary could otherwise skip or repeat a period.
    The last window includes the current month up to the scheduled date.
    """
    now = _instant(run_at)
    anchor = now.date().replace(day=1).isoformat()
    windows = [historical_month(anchor, index) for index in range(12)]
    windows.append({**current_month_window(now), 'index': 12, 'months': 13})
    return {'scheduled_at': now.isoformat(), 'anchor': anchor, 'windows': windows}
