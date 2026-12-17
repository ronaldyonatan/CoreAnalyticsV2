import base64
import unittest
from unittest.mock import MagicMock, patch
from flask import Flask
from app.routes.user_appearance_api import user_appearance_bp

USER='11111111-1111-4111-8111-111111111111'
ADMIN='22222222-2222-4222-8222-222222222222'
PNG=base64.b64encode(bytes.fromhex('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082')).decode()

class AvatarApiTest(unittest.TestCase):
    def setUp(self):
        app=Flask(__name__);app.register_blueprint(user_appearance_bp);self.client=app.test_client();self.url='/api/user-appearance/'+USER
    def test_authentication_required(self):
        with patch('app.routes.user_appearance_api.current_session',return_value=None):
            self.assertEqual(self.client.get(self.url).status_code,401)
    def test_csrf_and_permission_required(self):
        session={'user_id':ADMIN,'session_id':ADMIN}
        with patch.dict('os.environ',{'CORE_USER_AVATAR_LOCAL':'YES_LOCAL_ONLY'}), patch('app.routes.user_appearance_api.current_session',return_value=session), patch('app.routes.user_appearance_api.valid_csrf',return_value=False):
            self.assertEqual(self.client.patch(self.url,json={'color':'#123456','image':None}).status_code,403)
        with patch.dict('os.environ',{'CORE_USER_AVATAR_LOCAL':'YES_LOCAL_ONLY'}), patch('app.routes.user_appearance_api.current_session',return_value=session), patch('app.routes.user_appearance_api.valid_csrf',return_value=True), patch('app.services.management_pg_authorization.can_edit_user_management',return_value=False):
            self.assertEqual(self.client.patch(self.url,json={'color':'#123456','image':None}).status_code,403)
    def test_self_can_update_but_cannot_modify_another_user(self):
        session={'user_id':USER,'session_id':USER};conn=MagicMock();conn.__enter__.return_value=conn;conn.execute.return_value.fetchone.return_value={'session_id':USER}
        with patch.dict('os.environ',{'CORE_USER_AVATAR_LOCAL':'YES_LOCAL_ONLY'}), patch('app.routes.user_appearance_api.current_session',return_value=session), patch('app.routes.user_appearance_api.valid_csrf',return_value=True), patch('app.services.management_pg_authorization.can_edit_user_management',return_value=False), patch('app.services.identity_pg_repository._connect',return_value=conn), patch('app.services.management_pg_write_repository._audit'):
            self.assertEqual(self.client.patch(self.url,json={'color':'#123456','image':None}).status_code,200)
            self.assertEqual(self.client.patch('/api/user-appearance/'+ADMIN,json={'color':'#123456','image':None}).status_code,403)
            conn.execute.return_value.fetchone.return_value=None
            self.assertEqual(self.client.patch(self.url,json={'color':'#123456','image':None}).status_code,401)

    def test_png_and_color_save_are_validated(self):
        session={'user_id':ADMIN,'session_id':ADMIN};conn=MagicMock();conn.__enter__.return_value=conn
        with patch.dict('os.environ',{'CORE_USER_AVATAR_LOCAL':'YES_LOCAL_ONLY'}), patch('app.routes.user_appearance_api.current_session',return_value=session), patch('app.routes.user_appearance_api.valid_csrf',return_value=True), patch('app.services.management_pg_authorization.can_edit_user_management',return_value=True), patch('app.services.identity_pg_repository._connect',return_value=conn), patch('app.services.management_pg_write_repository._authorize_locked'), patch('app.services.management_pg_write_repository._audit'):
            self.assertEqual(self.client.patch(self.url,json={'color':'red','image':None}).status_code,400)
            self.assertEqual(self.client.patch(self.url,json={'color':'#123456','image':'bad'}).status_code,400)
            self.assertEqual(self.client.patch(self.url,json={'color':'#123456','image':PNG}).status_code,200)
            self.assertEqual(self.client.patch(self.url,json={'color':'#123456','image':None}).status_code,200)

if __name__=='__main__': unittest.main()
