from __future__ import annotations
import base64
import struct
from uuid import uuid4
from tools.e7a2c1_beam_voice_preflight import audit, decode_embedding, rows


def main():
    enc = base64.b64encode(struct.pack('<3f', 0.1,0.2,0.3)).decode()
    p = str(uuid4()); u = str(uuid4()); s = str(uuid4())
    profile = dict(voice_profile_id=p,user_id=u,threshold=.55,model_name='test',model_version='1',embedding_dimension=3,centroid_embedding_base64=enc,sample_count=1)
    sample = dict(voice_sample_id=s,voice_profile_id=p,sample_no=1,storage_path='voice/fake/enrollment/sample_001.wav',duration_ms=1200,quality_score=.9,embedding_base64=enc)
    assert audit([profile], lambda _: {'data':[sample]})['samples_valid'] == 1
    assert audit([{**profile, 'centroid_embedding_base64':'invalid'}], lambda _: {'data':[sample]}).get('profiles_invalid') == 1
    assert audit([profile], lambda _: {'data':[dict(sample,embedding_base64=base64.b64encode(struct.pack('<3f',float('nan'),.2,.3)).decode())]}).get('samples_invalid') == 1
    assert audit([profile], lambda _: {'data':[dict(sample,voice_profile_id=str(uuid4()))]}).get('samples_invalid') == 1
    assert audit([profile,profile], lambda _: {'data':[sample]}).get('profiles_invalid') == 1
    assert rows({'data': []}) == []
    try:decode_embedding('$$$')
    except ValueError:pass
    else:raise AssertionError('malformed base64 accepted')
    print('PASS: BEAM payload shape, UUID, centroid and sample validation')
    print('PASS: invalid, duplicate and non-finite biometric data rejected')
    print('RESULT: E7-A2C1 OFFLINE PREFLIGHT CONTRACT PASS (NO NETWORK/DB WRITES)')

if __name__=='__main__':main()
