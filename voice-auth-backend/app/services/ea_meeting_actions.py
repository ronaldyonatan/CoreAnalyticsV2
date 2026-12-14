"""Server-enforced approval of meeting actions in the EA workspace."""
from datetime import date, datetime, timezone
from uuid import uuid4


def _actions(state):
    result = {}
    for project_id, workspace in state.get('projectWorkspaces', {}).items():
        if not isinstance(workspace, dict): continue
        for meeting in workspace.get('records', []):
            if not isinstance(meeting, dict) or meeting.get('kind') != 'meeting': continue
            entries = meeting.get('actionItems', [])
            if not isinstance(entries, list): raise ValueError('invalid actions')
            invitees = {str(person.get('id')) for person in meeting.get('invitees', []) if isinstance(person, dict) and person.get('id')}
            for item in entries:
                if not isinstance(item, dict): raise ValueError('invalid action')
                action_id=item.get('id')
                if not isinstance(action_id,str) or not action_id or len(action_id)>200: raise ValueError('invalid id')
                key=(project_id,meeting.get('id'),action_id)
                if key in result: raise ValueError('duplicate action')
                for field in ('description','picUserId','picName','division','startDate','dueDate'):
                    limit = 8_000_000 if field == 'description' else 4000
                    if not isinstance(item.get(field),str) or len(item[field])>limit: raise ValueError('invalid field')
                if not item['description'].strip() or (item['picUserId'] and item['picUserId'] not in invitees): raise ValueError('invalid participant')
                if item.get('status') == 'approved' and not item['picUserId']: raise ValueError('approved action requires a participant')
                for field in ('startDate','dueDate'):
                    if item[field] and date.fromisoformat(item[field]).isoformat()!=item[field]: raise ValueError('invalid date')
                if item['startDate'] and item['dueDate'] and item['startDate']>item['dueDate']: raise ValueError('invalid range')
                if item.get('status') not in ('pending','approved'): raise ValueError('invalid status')
                result[key]=item
    return result


def valid_workspace_actions(state, previous):
    try:
        current, old = _actions(state), _actions(previous)
        for key, item in current.items():
            before=old.get(key)
            if before and before.get('status')=='approved':
                if item != before: return False
            elif item.get('status')!='pending' or any(k in item for k in ('approvedAt','approvedBy','taskId')):
                return False
        return all(item.get('status')!='approved' or key in current for key,item in old.items())
    except (ValueError, TypeError, OverflowError):
        return False


def approve_action(state, project_id, meeting_id, action_id, actor_id):
    """Mutate the locked workspace once; caller persists it in the same transaction."""
    actions=_actions(state)
    item=actions.get((project_id,meeting_id,action_id))
    if not item: raise ValueError('EA_ACTION_NOT_FOUND')
    if not item['picUserId'] or str(item['picUserId']) != str(actor_id): raise PermissionError('EA_ACTION_FORBIDDEN')
    if item['status']=='approved': return item['taskId']
    task_id=str(uuid4())
    item.update(status='approved',approvedAt=datetime.now(timezone.utc).isoformat(),approvedBy=str(actor_id),taskId=task_id)
    task={'id':task_id,'parentId':None,'name':item['description'].strip().split('\n')[0][:240],
          'description':item['description'].strip(),'pic':item['picName'],'picUserId':item['picUserId'],
          'division':item['division'],'startDate':item['startDate'],'endDate':item['dueDate'],
          'status':'todo','priority':'none','progress':0,'relatedRecordIds':[meeting_id],
          'activityLog':[{'id':str(uuid4()),'actor':item['picName'],'actorId':str(actor_id),'at':item['approvedAt'],'text':'Task dibuat dari tindak lanjut meeting yang disetujui'}]}
    state.setdefault('projectTasks',{}).setdefault(project_id,[]).append(task)
    return task_id
