"""Task editor JSON and transactional attachment handling for the EA workspace."""
import re
from urllib.parse import parse_qs, urlsplit

MAX_FILE = 10 * 1024 * 1024
MAX_UPLOAD = 30 * 1024 * 1024
EXTENSIONS = {'pdf', 'png', 'jpg', 'jpeg', 'webp', 'docx', 'xlsx', 'pptx', 'txt', 'csv'}
FILE_ID = re.compile(r'[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}')
NODES = {
    'doc', 'paragraph', 'text', 'heading', 'hardBreak', 'blockquote', 'horizontalRule',
    'taskList', 'taskItem', 'bulletList', 'orderedList', 'listItem', 'codeBlock',
    'table', 'tableHeader', 'tableCell', 'tableRow', 'projectMention', 'taskWhiteboard', 'driveLink',
}
MENTION_KINDS = ('task', 'document', 'meeting', 'person', 'whiteboard')
MARKS = {'bold', 'italic', 'underline', 'strike', 'code'}


def _text(value, limit):
    return isinstance(value, str) and len(value) <= limit and '\0' not in value


def _valid_drive_link(link):
    url, label = link.get('url'), link.get('label')
    if (not _text(label, 160) or not label.strip() or not _text(url, 2048)
            or re.search(r'[\s\\]', url)
            or not re.match(r'https://(?:drive|docs)\.google\.com/', url, re.I | re.ASCII)):
        return False
    parsed = urlsplit(url)
    if parsed.hostname == 'drive.google.com':
        if parsed.path == '/open':
            file_id = parse_qs(parsed.query, keep_blank_values=True).get('id', [''])[0]
            return bool(re.fullmatch(r'[\w-]+', file_id, re.ASCII))
        path = r'/(?:file/(?:u/\d+/)?d|(?:drive/)?(?:u/\d+/)?folders)/[\w-]+(?:/|$)'
    elif parsed.hostname == 'docs.google.com':
        path = r'/(?:document|spreadsheets|presentation|forms|drawings)/(?:u/\d+/)?d/(?:e/)?[\w-]+(?:/|$)'
    else:
        return False
    return bool(re.match(path, parsed.path, re.ASCII))


def _valid_node(node, available_boards, depth=0):
    if depth > 32 or not isinstance(node, dict) or set(node) - {'type', 'text', 'attrs', 'content', 'marks'}:
        return False
    kind = node.get('type')
    if not isinstance(kind, str) or kind not in NODES or (depth == 0) != (kind == 'doc'):
        return False
    attrs = node.get('attrs', {})
    marks = node.get('marks', [])
    children = node.get('content', [])
    if not isinstance(attrs, dict) or not isinstance(marks, list) or not isinstance(children, list):
        return False
    if any(not isinstance(m, dict) or set(m) != {'type'} or not isinstance(m['type'], str)
           or m['type'] not in MARKS for m in marks):
        return False
    if kind == 'text':
        return not attrs and not children and bool(node.get('text')) and _text(node['text'], 250000)
    if 'text' in node:
        return False
    if kind == 'taskWhiteboard':
        if (children or marks or set(attrs) != {'id'} or not _text(attrs['id'], 64)
                or attrs['id'] not in available_boards):
            return False
        available_boards.remove(attrs['id'])
        return True
    if kind == 'driveLink':
        return not children and set(attrs) == {'url', 'label'} and _valid_drive_link(attrs)
    if kind == 'projectMention':
        return (not children and set(attrs) == {'id', 'kind', 'label'}
                and attrs['kind'] in MENTION_KINDS
                and bool(attrs['id']) and _text(attrs['id'], 256) and _text(attrs['label'], 500))
    if kind in ('tableCell', 'tableHeader'):
        if set(attrs) - {'rowspan', 'colspan', 'colwidth', 'align'} or attrs.get('align') not in (None, 'left', 'right', 'center', 'justify'):
            return False
        if any(type(attrs.get(key, 1)) is not int or not 1 <= attrs.get(key, 1) <= 1000 for key in ('rowspan', 'colspan')):
            return False
        widths = attrs.get('colwidth')
        if widths is not None and (not isinstance(widths, list) or len(widths) > 1000
                                   or any(type(w) is not int or not 0 <= w <= 10000 for w in widths)):
            return False
    elif kind == 'taskItem':
        if set(attrs) - {'checked'} or type(attrs.get('checked', False)) is not bool:
            return False
    elif kind == 'heading':
        if set(attrs) != {'level'} or attrs['level'] not in (1, 2, 3):
            return False
    elif kind == 'orderedList':
        if set(attrs) - {'start', 'type'} or type(attrs.get('start', 1)) is not int or attrs.get('type') not in (None, '1', 'i', 'I', 'a', 'A'):
            return False
    elif kind == 'codeBlock':
        if set(attrs) - {'language'} or (attrs.get('language') is not None and not _text(attrs['language'], 80)):
            return False
    elif attrs:
        return False
    return all(_valid_node(child, available_boards, depth + 1) for child in children)


def _valid_boards(boards):
    if not isinstance(boards, list) or len(boards) > 10:
        return False
    ids = set()
    for board in boards:
        if (not isinstance(board, dict) or set(board) != {'id', 'title', 'shapes'}
                or not _text(board['id'], 64) or not board['id'].strip() or board['id'] in ids
                or not _text(board['title'], 120)
                or not isinstance(board['shapes'], list) or len(board['shapes']) > 500):
            return False
        ids.add(board['id'])
        nodes = set()
        targets = set()
        for shape in board['shapes']:
            if (not isinstance(shape, dict) or not {'kind', 'color', 'points', 'text'} <= shape.keys()
                    or shape['kind'] not in ('pen', 'rect', 'ellipse', 'diamond', 'arrow', 'note', 'text')
                    or not _text(shape['color'], 7) or not re.fullmatch('#[0-9a-fA-F]{6}', shape['color'])
                    or not _text(shape['text'], 180)):
                return False
            points = shape['points']
            if (not isinstance(points, list) or not 4 <= len(points) <= 4000 or len(points) % 2
                    or any(type(n) is not int or not -4096 <= n <= 4096 for n in points)):
                return False
            extra = shape.keys() - {'kind', 'color', 'points', 'text'}
            if 'groupId' in extra:
                if not _text(shape['groupId'], 64) or not shape['groupId'].strip():
                    return False
                extra.remove('groupId')
            if 'mind' in extra:
                if shape['mind'] is not True or shape['kind'] not in ('rect', 'ellipse') or 'id' not in extra:
                    return False
                extra.remove('mind')
            if 'labelOffset' in extra:
                offset = shape['labelOffset']
                if (shape['kind'] not in ('arrow', 'pen') or not shape['text'].strip()
                        or not isinstance(offset, dict) or set(offset) != {'x', 'y'}
                        or type(offset['x']) is not int or abs(offset['x']) > 4800
                        or type(offset['y']) is not int or abs(offset['y']) > 2560):
                    return False
                extra.remove('labelOffset')
            if shape['kind'] == 'arrow':
                if extra - {'start', 'end', 'route'} or shape.get('route', 'straight') not in ('straight', 'elbow'):
                    return False
                ends = set()
                for key in ('start', 'end'):
                    if key not in shape:
                        continue
                    ref = shape[key]
                    if (not isinstance(ref, dict) or set(ref) != {'shapeId', 'side'}
                            or not _text(ref['shapeId'], 64) or ref['shapeId'] in ends
                            or ref['side'] not in ('top', 'right', 'bottom', 'left', 'auto')):
                        return False
                    ends.add(ref['shapeId'])
                targets.update(ends)
            elif extra:
                # Legacy nodes have no id. Only addressable nodes can be connected.
                if (shape['kind'] == 'pen' or extra != {'id'} or not _text(shape['id'], 64)
                        or not shape['id'].strip() or shape['id'] in nodes):
                    return False
                nodes.add(shape['id'])
        if not targets <= nodes:
            return False
    return True


def _valid_comments(comments):
    if not isinstance(comments, list):
        return False
    seen = set()
    for comment in comments:
        if not isinstance(comment, dict):
            return False
        if 'parts' not in comment:  # Existing plain text comments
            continue
        parts = comment['parts']
        key = comment.get('id')
        if (not _text(key, 256) or not key or key in seen
                or not isinstance(parts, list) or not 1 <= len(parts) <= 2000
                or not _text(comment.get('text'), 2000) or not comment['text'].strip()):
            return False
        seen.add(key)
        text = []
        for part in parts:
            if isinstance(part, str):
                if not _text(part, 2000):
                    return False
                text.append(part)
            elif not isinstance(part, dict):
                return False
            elif part.get('kind') == 'gdrive':
                if set(part) != {'kind', 'label', 'url'} or not _valid_drive_link(part):
                    return False
                text.append(part['label'])
            elif part.get('kind') == 'file':
                if (set(part) != {'kind', 'file'} or not isinstance(part['file'], dict)
                        or not _text(part['file'].get('name'), 180)):
                    return False
                text.append(part['file']['name'])
            elif (set(part) == {'kind', 'id', 'label'} and part['kind'] in MENTION_KINDS
                  and _text(part['id'], 256) and part['id'] and _text(part['label'], 500) and part['label']):
                text.append('@' + part['label'])
            else:
                return False
        if ''.join(text).strip() != comment['text']:
            return False
    return True


def valid_task_details(state):
    # Legacy drawings have no document block. New blocks may only reference a
    # drawing from this task, once, no matter how deeply the block is nested.
    return all(isinstance(t, dict) and _valid_boards(t.get('whiteboards', []))
               and ('details' not in t or _valid_node(t['details'], {b['id'] for b in t.get('whiteboards', [])}))
               and _valid_comments(t.get('comments', []))
               for tasks in state.get('projectTasks', {}).values() for t in tasks)


def _task_files(task):
    files = task.get('attachments', [])
    if not isinstance(files, list) or len(files) > 20:
        raise ValueError('Invalid attachment count')
    for file in files:
        yield None, file
    for comment in task.get('comments', []):
        files = [part.get('file') for part in comment.get('parts', [])
                 if isinstance(part, dict) and part.get('kind') == 'file']
        if len(files) > 20:
            raise ValueError('Invalid comment attachment count')
        for file in files:
            yield comment['id'], file


def _files(state):
    result = {}
    for project, tasks in state.get('projectTasks', {}).items():
        for task in tasks:
            for comment_id, f in _task_files(task):
                if not isinstance(f, dict) or set(f) != {'id', 'name', 'size'}:
                    raise ValueError('Invalid metadata')
                key, name, size = f['id'], f['name'], f['size']
                if (not _text(key, 36) or not FILE_ID.fullmatch(key) or key in result
                        or not _text(name, 180) or re.search(r'[\\/\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', name)
                        or '.' not in name or name.rsplit('.', 1)[1].lower() not in EXTENSIONS
                        or type(size) is not int or not 1 <= size <= MAX_FILE
                        or not _text(task.get('id'), 256) or not task['id']):
                    raise ValueError('Invalid attachment')
                result[key] = (project, task['id'], name, size, comment_id)
    return result


def attachment_changes(state, previous, uploads):
    """Validate the complete delta before writing anything. IDs cannot move or be reused."""
    before, after = _files(previous), _files(state)
    added = after.keys() - before.keys()
    if (any(before[key] != after[key] for key in before.keys() & after.keys())
            or set(uploads) != added or sum(after[key][3] for key in added) > MAX_UPLOAD):
        raise ValueError('File delta does not match the task')
    new = []
    for key in added:
        project, task, name, size, _ = after[key]
        content = uploads[key].read(size + 1)
        if len(content) != size:
            raise ValueError('File size does not match')
        new.append((key, project, task, name, content))
    return new, before.keys() - after.keys()


def save_attachments(cursor, workspace, actor, changes):
    new, removed = changes
    for key, project, task, name, content in new:
        cursor.execute("""INSERT INTO ca_ea.task_file (id, workspace_id, project_id, task_id, filename, contents, uploaded_by)
                          VALUES (%s, %s, %s, %s, %s, %s, %s)""",
                       (key, workspace, project, task, name, content, actor))
    for key in removed:
        cursor.execute('DELETE FROM ca_ea.task_file WHERE workspace_id = %s AND id = %s', (workspace, key))
