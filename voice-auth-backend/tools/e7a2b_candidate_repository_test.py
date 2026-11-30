"""Offline verification: no DB, no creds, no biometric rows exported."""
import math
import struct
from uuid import uuid4

from app.services.voice_pg_candidate_repository import (
    VoiceCandidateDataError, decode_candidate_profile,
    read_active_voice_candidate_profiles,
)


def reject(call):
    try:
        call()
    except (VoiceCandidateDataError, ValueError, RuntimeError):
        return
    raise AssertionError('unsafe candidate data accepted')


def main():
    row = dict(voice_profile_id=uuid4(), user_id=uuid4(), profile_status='ACTIVE',
               threshold=0.55, embedding_dimension=3,
               centroid_embedding=struct.pack('<fff', 0.0, 0.6, 0.8))
    value = decode_candidate_profile(row)
    assert value['embedding'] == struct.unpack('<fff', row['centroid_embedding'])
    print('PASS: bounded float32 active profile decoding')
    for invalid in [dict(row, centroid_embedding=b'bad'),
                    dict(row, centroid_embedding=struct.pack('<fff', 0.0, math.nan, 1.0)),
                    dict(row, profile_status='REVOKED'),
                    dict(row, user_id='spoofed'),
                    dict(row, threshold=float('nan'))]:
        reject(lambda invalid=invalid: decode_candidate_profile(invalid))
    print('PASS: malformed/revoked/nonfinite candidate profiles rejected')
    class FakeCursor:
        def __init__(self, context):
            self.context=context
            self.index=0
        def __enter__(self): return self
        def __exit__(self,*args): return False
        def execute(self, sql, params=None):
            self.index+=1
            if self.index==2:
                assert 'WHERE profile_status' in sql
                assert params == (500,)
        def fetchone(self): return self.context
        def fetchall(self): return [(
            row['voice_profile_id'],row['user_id'],row['profile_status'],
            row['threshold'],row['embedding_dimension'],row['centroid_embedding']
        )]
    class FakeConnection:
        def __init__(self,ctx): self.ctx=ctx
        def cursor(self): return FakeCursor(self.ctx)
    allowed=('coreanalytics_c1_test','coreanalytics_e7a2_voice_reader','on')
    profiles=read_active_voice_candidate_profiles(FakeConnection(allowed))
    assert len(profiles)==1 and profiles[0]['user_id']==str(row['user_id'])
    for denied in [
        ('coreanalytics','coreanalytics_e7a2_voice_reader','on'),
        ('coreanalytics_c1_test','coreanalytics_app','on'),
        ('coreanalytics_c1_test','coreanalytics_e7a2_voice_reader','off'),
    ]:
        reject(lambda denied=denied: read_active_voice_candidate_profiles(FakeConnection(denied)))
    reject(lambda: read_active_voice_candidate_profiles(FakeConnection(allowed),limit=501))
    print('PASS: exact DB/role/read-only context enforced; parameterized bounded query')
    print('RESULT: E7-A2B OFFLINE REPOSITORY CONTRACT PASS (MOCKED; NO DB WRITES)')

if __name__ == '__main__':
    main()
