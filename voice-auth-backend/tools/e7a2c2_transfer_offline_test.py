"""No BEAM / DB interaction."""
import base64, math, struct
from tools.e7a2c2_voice_candidate_transfer import embedding_bytes

def test():
    good = struct.pack('<fff', 0.2, 0.3, -0.4)
    assert embedding_bytes(base64.b64encode(good).decode(), 3) == good
    for data, dim in [(base64.b64encode(good).decode(), 2),
                      (base64.b64encode(struct.pack('<f', math.nan)).decode(), 1),
                      ('garbage!', None)]:
        try: embedding_bytes(data, dim)
        except ValueError: pass
        else: raise AssertionError('invalid embedding accepted')
    print('PASS: strict float32 embedding validation')
    print('RESULT: E7-A2C2 OFFLINE TRANSFER INPUT CONTRACT PASS (NO DATA TRANSFER)')

if __name__ == '__main__': test()
