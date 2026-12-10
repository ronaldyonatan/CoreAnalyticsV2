"""Queue invitations for newly created meetings; never backfill legacy records."""
from datetime import datetime
from app.services.ea_calendar_invites import _email


def new_meetings(old, new):
    previous = {record.get('id') for project in (old or {}).get('projectWorkspaces', {}).values() if isinstance(project, dict) for record in project.get('records', []) if isinstance(record, dict)}
    projects = {activity.get('id'): activity.get('name', '') for key in ('activities', 'independentProjects') for activity in new.get(key, [])}
    for project_id, project in new.get('projectWorkspaces', {}).items():
        for record in project.get('records', []):
            if not isinstance(record, dict):
                continue
            if record.get('kind') != 'meeting' or not record.get('inviteOnCreate') or record.get('id') in previous:
                continue
            if project_id not in projects or not record.get('id') or not record.get('title'):
                raise ValueError('EA_INVITATION_INVALID')
            start = datetime.fromisoformat(f"{record.get('date')}T{record.get('startTime')}")
            end = datetime.fromisoformat(f"{record.get('date')}T{record.get('endTime')}")
            if start.tzinfo or end.tzinfo or end <= start:
                raise ValueError('EA_INVITATION_INVALID')
            invitees = record.get('invitees', [])
            if not isinstance(invitees, list) or len(invitees) > 100:
                raise ValueError('EA_INVITATION_INVALID')
            seen = set()
            for person in invitees:
                email = _email(person.get('email', '')).lower()
                if email in seen:
                    continue
                seen.add(email)
                yield project_id, record, projects[project_id], email


def enqueue(cursor, old, new):
    from psycopg.types.json import Jsonb
    for project_id, meeting, project_name, email in new_meetings(old, new):
        payload = {'meeting': meeting, 'project': project_name}
        cursor.execute('''INSERT INTO ca_ea.meeting_invitation (meeting_id, project_id, recipient, payload)
                          VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING''', (meeting['id'], project_id, email, Jsonb(payload)))
