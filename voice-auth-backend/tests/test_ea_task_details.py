import io
import json
import unittest
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch
from uuid import uuid4

from flask import Flask

from app.routes import enterprise_architecture_api as api
from app.services.ea_task_details import attachment_changes, valid_task_details


def workspace(task):
    return dict(plans=[], kpis=[], cascade=[], activities=[], published=[], templates={},
                regular={}, manual={}, unitRows={}, projectTasks={'p': [task]})


class TaskDetailTests(unittest.TestCase):
    def setUp(self):
        self.file = dict(id=str(uuid4()), name='Hasil uji.txt', size=4)
        self.task = dict(id='t', description='Catatan', attachments=[self.file])
        self.state = workspace(self.task)

    def test_inline_whiteboard_references_are_local_and_unique(self):
        board = dict(id='board', title='Flow', shapes=[])
        self.task['whiteboards'] = [board]
        self.assertTrue(valid_task_details(self.state))  # Old task without a rich document
        block = dict(type='taskWhiteboard', attrs={'id': board['id']})
        self.task['details'] = dict(type='doc', content=[dict(type='blockquote', content=[block])])
        self.assertTrue(valid_task_details(self.state))
        self.state['projectTasks']['p'].append(dict(id='other', whiteboards=[dict(board, id='other-board')]))
        for invalid in [block, dict(block, attrs={'id': 'other-board'}), dict(block, attrs={'id': []}),
                        dict(block, attrs={'id': 'board', 'title': 'extra'})]:
            self.task['details']['content'].append(invalid)
            self.assertFalse(valid_task_details(self.state))
            self.task['details']['content'].pop()
        self.task['whiteboards'].append(board)
        self.assertFalse(valid_task_details(self.state))

    def test_drive_links_in_description_and_comments(self):
        valid = ['https://drive.google.com/file/d/Example_1/view?usp=sharing',
                 'https://drive.google.com/drive/u/0/folders/Example', 'https://drive.google.com/open?id=abc',
                 'https://docs.google.com/document/d/test/edit',
                 'https://docs.google.com/spreadsheets/d/sheet/edit?resourcekey=0-abc#gid=71',
                 'https://docs.google.com/presentation/u/1/d/slides/edit']
        invalid = [None, [], 'javascript:alert(0)', 'http://drive.google.com/file/d/demo',
                   'https://evil.example@drive.google.com/file/d/id', 'https://docs.google.com.example.com/document/d/id',
                   'https://drive.google.com/open?id=', 'https://drive.google.com/drive/my-drive',
                   valid[0] + ' ', valid[0] + 'x' * 2048]
        for url in valid + invalid:
            with self.subTest(url=url):
                attrs = dict(url=url, label='Contoh')
                doc = dict(type='doc', content=[dict(type='paragraph', content=[dict(type='driveLink', attrs=attrs)])])
                comment = dict(id='c', text='Baca Contoh', parts=['Baca ', dict(kind='gdrive', **attrs)])
                self.assertEqual(valid_task_details(workspace(dict(details=doc))), url in valid)
                self.assertEqual(valid_task_details(workspace(dict(comments=[comment]))), url in valid)
        for part in [dict(label=''), dict(label='x' * 161), dict(extra=True), dict(label='Different')]:
            link = dict(dict(kind='gdrive', url=valid[0], label='Contoh'), **part)
            self.assertFalse(valid_task_details(workspace(dict(comments=[dict(id='c', text='Contoh', parts=[link])]))))

    def test_project_mentions_in_description_and_comments(self):
        for kind in ('task', 'document', 'meeting', 'person', 'whiteboard', 'unknown'):
            with self.subTest(kind=kind):
                ref = dict(kind=kind, id='item', label='Contoh')
                doc = dict(type='doc', content=[dict(type='paragraph', content=[
                    dict(type='projectMention', attrs=ref)])])
                comment = dict(id='comment', text='@Contoh', parts=[ref])
                self.assertEqual(valid_task_details(workspace(dict(details=doc))), kind != 'unknown')
                self.assertEqual(valid_task_details(workspace(dict(comments=[comment]))), kind != 'unknown')

    def test_text_and_structured_content(self):
        self.assertTrue(valid_task_details(workspace({'description': 'sebelumnya'})))
        self.task['details'] = {'type': 'doc', 'content': [
            {'type': 'paragraph', 'content': [
                {'type': 'text', 'text': 'Periksa ', 'marks': [{'type': 'bold'}]},
                {'type': 'projectMention', 'attrs': {'id': 'doc', 'kind': 'document', 'label': 'SOP'}}]},
            {'type': 'table', 'content': [{'type': 'tableRow', 'content': [
                {'type': 'tableHeader', 'attrs': {'align': None, 'colspan': 1, 'rowspan': 1, 'colwidth': None},
                 'content': [{'type': 'paragraph'}]}]}]}]}
        self.assertTrue(valid_task_details(self.state))
        self.task['details']['content'][0]['attrs'] = {'onclick': 'unsafe'}
        self.assertFalse(valid_task_details(self.state))
        for node in [{'type': 'script'}, {'type': 'text', 'text': 'a', 'marks': [{'type': 'link'}]},
                     {'type': 'projectMention', 'attrs': {'id': {}, 'label': 'n', 'kind': 'task'}}]:
            self.task['details'] = {'type': 'doc', 'content': [node]}
            self.assertFalse(valid_task_details(self.state))

    def test_board_geometry_and_colors(self):
        shape = dict(kind='rect', points=[40, 20, 120, 200], text='', color='#e0e0ff')
        self.task['whiteboards'] = [dict(id='b', title='Ide', shapes=[shape])]
        self.assertTrue(valid_task_details(self.state))
        shape['points'].append('x')
        self.assertFalse(valid_task_details(self.state))
        shape['points'].pop()
        shape['color'] = 'url(x)'
        self.assertFalse(valid_task_details(self.state))

    def test_groups_and_topics(self):
        node = dict(kind='ellipse', points=[5, 5, 150, 90], color='#abcdef', text='Root',
                    id='root', mind=True, groupId='g')
        board = dict(id='b', title='Map', shapes=[node])
        self.task['whiteboards'] = [board]
        self.assertTrue(valid_task_details(self.state))
        for change in [dict(groupId=' '), dict(groupId=[]), dict(mind=1), dict(kind='pen'), dict(id='')]:
            board['shapes'] = [dict(node, **change)]
            self.assertFalse(valid_task_details(self.state))

    def test_whiteboard_line_labels(self):
        line = dict(kind='arrow', points=[10, 20, 50, 20, 50, 180], color='#71d9fa', text='Setuju',
                    labelOffset=dict(x=-50, y=35))
        board = dict(id='w', title='Flow', shapes=[line, dict(line, kind='pen')])
        self.task['whiteboards'] = [board]
        self.assertTrue(valid_task_details(self.state))
        for invalid in [dict(kind='rect'), dict(text='  '), dict(labelOffset=[]), dict(labelOffset={'x': 1}),
                        dict(labelOffset=dict(x=1, y=1, extra=True)), dict(labelOffset=dict(x=False, y=0)),
                        dict(labelOffset=dict(x=4801, y=0)), dict(labelOffset=dict(x=0, y=-2561))]:
            with self.subTest(invalid=invalid):
                board['shapes'] = [dict(line, **invalid)]
                self.assertFalse(valid_task_details(self.state))

    def test_whiteboard_connectors(self):
        a = dict(id='a', kind='rect', color='#71d9fa', points=[10, 20, 90, 80], text='Review')
        b = dict(a, id='b', kind='diamond', points=[170, 140, 310, 220])
        arrow = dict(kind='arrow', color='#71d9fa', points=[90, 50, 240, 50, 240, 140], text='',
                     route='elbow', start=dict(shapeId='a', side='right'), end=dict(shapeId='b', side='auto'))
        board = dict(id='w', title='Flow', shapes=[arrow, a, b])
        self.task['whiteboards'] = [board]
        self.assertTrue(valid_task_details(self.state))
        for change in [dict(route='curved'), dict(id='c'), dict(start=None),
                       dict(start=dict(shapeId='b', side='left')), dict(end=dict(shapeId='z', side='top')),
                       dict(start=dict(shapeId=[], side='auto')), dict(start=dict(shapeId='a', side='x')),
                       dict(start=dict(shapeId='a', side='right', onclick='x'))]:
            board['shapes'] = [a, b, dict(arrow, **change)]
            self.assertFalse(valid_task_details(self.state))
        for invalid in [dict(a, id='b'), dict(a, id=''), dict(a, kind='pen'), dict(a, end=arrow['end'])]:
            board['shapes'] = [invalid, b, arrow]
            self.assertFalse(valid_task_details(self.state))
        board['shapes'] = [a, arrow]
        self.task['whiteboards'].append(dict(id='w2', title='Other', shapes=[b]))
        self.assertFalse(valid_task_details(self.state))
        board['shapes'] = [a, dict(arrow, route='straight')]
        del board['shapes'][1]['end']
        self.assertTrue(valid_task_details(self.state))

    def test_file_delta(self):
        key = self.file['id']
        self.assertEqual(attachment_changes(self.state, {}, {key: io.BytesIO(b'test')}),
                         ([(key, 'p', 't', self.file['name'], b'test')], set()))
        self.assertEqual(attachment_changes(self.state, self.state, {}), ([], set()))
        self.assertEqual(attachment_changes({}, self.state, {}), ([], {key}))
        for uploads in ({}, {key: io.BytesIO(b'test!')}, {'wrong': io.BytesIO(b'test')}):
            with self.assertRaises(ValueError):
                attachment_changes(self.state, {}, uploads)
        with self.assertRaises(ValueError):
            attachment_changes(workspace(dict(self.task, id='other')), self.state, {})
        for invalid in [dict(name='../../a.txt'), dict(name='script.js'), dict(size=10485761),
                        dict(name='a\n.txt'), dict(size=0), dict(id='x')]:
            with self.assertRaises(ValueError):
                attachment_changes(workspace(dict(self.task, attachments=[dict(self.file, **invalid)])),
                                   {}, {key: io.BytesIO(b'test')})

    def test_inline_comment_attachments(self):
        key = self.file['id']
        comment = dict(id='c', text='Cek @SOP @Rina Hasil uji.txt', parts=[
            'Cek ', dict(kind='document', id='d', label='SOP'), ' ',
            dict(kind='person', id='u', label='Rina'), ' ', dict(kind='file', file=self.file)])
        old = {'id': 'legacy', 'text': 'Catatan awal'}
        state = workspace(dict(id='t', comments=[old, comment]))
        self.assertTrue(valid_task_details(state))
        self.assertEqual(attachment_changes(state, {}, {key: io.BytesIO(b'test')}),
                         ([(key, 'p', 't', self.file['name'], b'test')], set()))
        self.assertEqual(attachment_changes(state, state, {}), ([], set()))
        self.assertEqual(attachment_changes(workspace(dict(id='t', comments=[old])), state, {}), ([], {key}))
        with self.assertRaises(ValueError):
            attachment_changes(state, {}, {})
        with self.assertRaises(ValueError):
            attachment_changes(state, self.state, {})  # Cannot reuse a task-level attachment.
        with self.assertRaises(ValueError):
            attachment_changes(workspace(dict(id='t', comments=[dict(comment, id='other')])), state, {})
        with self.assertRaises(ValueError):
            attachment_changes(workspace(dict(id='t', comments=[comment, dict(comment, id='other')])), {}, {})
        for bad in [dict(parts=[{'kind': 'html', 'value': '<b>x</b>'}]), dict(parts=[None]),
                    dict(parts=[dict(kind='file', file={})]), dict(parts=[dict(kind='task', id=[], label='x')]),
                    dict(text='berbeda'), dict(parts=['a' * 2001], text='a' * 2001)]:
            self.assertFalse(valid_task_details(workspace(dict(id='t', comments=[dict(comment, **bad)]))))
        for file in [dict(self.file, name='bad.html'), dict(self.file, size=10485761)]:
            with self.assertRaises(ValueError):
                attachment_changes(workspace(dict(id='t', comments=[dict(
                    comment, parts=[dict(kind='file', file=file)], text=file['name'])])), {}, {key: io.BytesIO(b'test')})

    def test_workspace_multipart_and_download(self):
        app = Flask(__name__)
        app.register_blueprint(api.enterprise_architecture_bp)
        client = app.test_client()
        key = self.file['id']
        url = '/api/enterprise-architecture'
        self.assertEqual(client.get(url + '/task-files/' + key).status_code, 401)
        self.assertEqual(client.put(url + '/workspace', data={'file': (io.BytesIO(b'a'), 'a.txt')}).status_code, 403)
        conn = MagicMock()
        cursor = conn.__enter__.return_value.cursor.return_value.__enter__.return_value
        actor = str(uuid4())
        with patch.object(api, 'identity_connect', return_value=conn), patch.object(api, 'valid_csrf', return_value=True), \
                patch.object(api, '_session_user', return_value=actor), patch.object(api, 'enqueue'):
            cursor.fetchone.side_effect = [None, (False,)]
            self.assertEqual(client.get(url + '/task-files/' + key).status_code, 403)
            self.assertEqual(client.put(url + '/workspace', json={}).status_code, 403)

            def upload():
                payload = json.dumps({'state': self.state, 'revision': 1}).encode()
                return client.put(url + '/workspace', data={
                    'workspace': (io.BytesIO(payload), 'workspace.json'),
                    key: (io.BytesIO(b'test'), self.file['name'])})
            cursor.fetchone.side_effect = [(True,), (2, {})]
            self.assertEqual(upload().status_code, 409)
            self.assertFalse(any('INSERT INTO ca_ea.task_file' in str(call) for call in cursor.execute.call_args_list))
            cursor.fetchone.side_effect = [(True,), (1, {}), (2, datetime.now(timezone.utc))]
            self.assertEqual(upload().json['revision'], 2)
            self.assertIn('INSERT INTO ca_ea.task_file', cursor.execute.call_args.args[0])
            self.assertEqual(cursor.execute.call_args.args[1][-2:], (b'test', actor))
            # Comments use the same authenticated upload and download path.
            self.task.pop('attachments')
            self.task['comments'] = [dict(id='c', text=self.file['name'], parts=[dict(kind='file', file=self.file)])]
            cursor.fetchone.side_effect = [(True,), (1, {}), (2, datetime.now(timezone.utc))]
            self.assertEqual(upload().json['revision'], 2)
            self.assertEqual(cursor.execute.call_args.args[1][-2:], (b'test', actor))
            cursor.fetchone.side_effect = [(False,), (self.file['name'], b'test')]
            result = client.get(url + '/task-files/' + key)
            self.assertEqual(result.data, b'test')
            self.assertIn('attachment', result.headers['Content-Disposition'])
            self.assertEqual(result.headers['X-Content-Type-Options'], 'nosniff')
            self.assertIn('no-store', result.headers['Cache-Control'])
            result.close()
