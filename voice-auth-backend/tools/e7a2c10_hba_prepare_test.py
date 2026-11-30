from tools.e7a2c10_hba_prepare import transform

def check():
    original = '''# BEGIN CoreAnalytics E7-A2C6 transfer-login guard (managed)\nlocal coreanalytics_c1_test coreanalytics_e7a2_voice_transfer_login scram-sha-256\nlocal all coreanalytics_e7a2_voice_transfer_login reject\nhost all coreanalytics_e7a2_voice_transfer_login all reject\n# END CoreAnalytics E7-A2C6 transfer-login guard (managed)\nlocal   all   all   trust\nhost all all 127.0.0.1/32 trust\nhost all all ::1/128 trust\nlocal replication all trust\nhost replication all 127.0.0.1/32 trust\n'''
    new, changes = transform(original)
    assert len(changes) == 3
    assert new.count('scram-sha-256') == 4
    assert 'local replication all trust' in new
    assert 'host replication all 127.0.0.1/32 trust' in new
    assert 'local all coreanalytics_e7a2_voice_transfer_login reject' in new
    try:
        transform(original.replace('# BEGIN CoreAnalytics E7-A2C6 transfer-login guard (managed)', '# removed'))
    except ValueError:
        pass
    else:
        raise AssertionError('Missing guard must be rejected')
    try:
        transform(new)
    except ValueError:
        pass
    else:
        raise AssertionError('Already changed rules must be rejected instead of re-staging')
    print('PASS: only three general local/loopback trust rules targeted')
    print('PASS: E7-A2C6 guard and replication left intact; fail-closed on drift')
    print('RESULT: E7-A2C10 OFFLINE PREPARATION CONTRACT PASS (NO DB CHANGES)')

if __name__ == '__main__':
    check()
