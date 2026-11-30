"""Unit regression checks for Phase 3.1 Scheduler; no database/network involved."""
import importlib
import sys
import types
import unittest
from unittest.mock import patch


class SchedulerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        # Fake BEAM-dependent imports so tests are runnable without live credentials.
        clients = types.ModuleType('app.clients.core_api_client')
        clients.core_api = types.SimpleNamespace(session=object(), url='unused', timeout=1)
        clients.CoreApiClient = object
        connections = types.ModuleType('app.services.studio_connections')
        connections._rows = lambda x: x
        with patch.dict(sys.modules, {
            'app.clients.core_api_client': clients,
            'app.services.studio_connections': connections,
        }):
            cls.scheduler = importlib.import_module('app.services.studio_scheduler')

    def setUp(self):
        auth = patch.object(self.scheduler, 'require_access', return_value='OWNER')
        auth.start(); self.addCleanup(auth.stop)
        from app.services.studio_pipelines import pipeline_store
        graph = patch.object(pipeline_store, 'get', return_value={'document': {'graph': {'sources': []}}})
        self.pipeline_get = graph.start(); self.addCleanup(graph.stop)

    def test_temporary_file_source_cannot_be_scheduled(self):
        self.pipeline_get.return_value={'document':{'graph':{'sources':[{'kind':'file','file_source_id':'c8355667-4044-4d24-a334-f8d4f88d0c9f'}]}}}
        with patch('app.services.studio_file_sources.get',return_value={'reusable':False}), patch.object(self.scheduler,'_rpc') as rpc:
            with self.assertRaisesRegex(self.scheduler.SchedulerError,'FILE_SOURCE_NOT_PERSISTENT'):
                self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',self.form(target_type='PIPELINE',pipeline_version=2))
        rpc.assert_not_called()

    def test_reusable_file_scheduling_requires_confirmed_worker_storage(self):
        self.pipeline_get.return_value={'document':{'graph':{'sources':[{'kind':'file','file_source_id':'c8355667-4044-4d24-a334-f8d4f88d0c9f'}]}}}
        form=self.form(target_type='PIPELINE',pipeline_version=2)
        with patch('app.services.studio_file_sources.get',return_value={'reusable':True}),patch.object(self.scheduler,'_rpc',return_value={}) as rpc:
            with patch.dict('os.environ',{},clear=True):
                with self.assertRaisesRegex(self.scheduler.SchedulerError,'STORAGE_NOT_CONFIRMED'):
                    self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',form)
            rpc.assert_not_called()
            with patch.dict('os.environ',{'STUDIO_FILE_SOURCE_SCHEDULING_ENABLED':'true'},clear=True):
                self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',form)
            rpc.assert_called_once()

    def form(self, **updates):
        result = dict(schedule_id=None, schedule_name='Finance pagi', target_type='STORED',
                      target_id='c8355667-4044-4d24-a334-f8d4f88d0c9f', pipeline_version=None,
                      frequency='DAILY', interval_minutes=None, time_of_day='07:00',
                      week_day=None, month_day=None, enabled=True)
        result.update(updates)
        return result

    def test_daily_stored_data_accepts_correct_fields(self):
        with patch.object(self.scheduler, '_rpc', return_value={'success': True}) as rpc:
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13', self.form())
            self.assertEqual(rpc.call_args.kwargs['Frequency'], 'DAILY')
            self.assertEqual(rpc.call_args.kwargs['TargetType'], 'STORED')

    def test_cutover_status_counts_enabled_and_rejects_partial_scope(self):
        from app.services import studio_native_beam_verification as verification

        actor = '397ebb69-2aab-4bb0-89b6-731c1b95ab13'
        first = '29e16f67-a44e-4c4b-af49-ba2959b9942d'
        second = '081c22db-b866-41f9-8d56-42233f9174f5'
        rows = [self.form(schedule_id=first), self.form(schedule_id=second, enabled=False)]
        definitions = {row['schedule_id']: verification.schedule_metadata({'id': row['schedule_id']}, row)['definition']
                       for row in rows}
        with patch.object(verification, 'list_schedules', return_value=rows):
            self.assertEqual(verification.schedule_handoff_status(actor, definitions),
                             {'total':2,'enabled':1})
            with self.assertRaisesRegex(verification.VerificationError, 'BEAM_SCHEDULE_COVERAGE_CHANGED'):
                verification.schedule_handoff_status(actor, {first: definitions[first]})
            drifted = {**definitions, first: {**definitions[first], 'schedule_name': 'Changed'}}
            with self.assertRaisesRegex(verification.VerificationError, 'BEAM_SCHEDULE_DEFINITION_DRIFT'):
                verification.schedule_handoff_status(actor, drifted)

    def test_cutover_status_observes_stale_queued_jobs_after_pause(self):
        from app.services import studio_native_beam_verification as verification

        actor = '397ebb69-2aab-4bb0-89b6-731c1b95ab13'
        schedule = '29e16f67-a44e-4c4b-af49-ba2959b9942d'
        row = self.form(schedule_id=schedule, enabled=False)
        definitions = {schedule: verification.schedule_metadata({'id': schedule}, row)['definition']}
        jobs = [
            {'dataset_id': row['target_id'], 'status': 'QUEUED', 'created_at': '2026-11-12T00:00:00'},
            {'dataset_id': row['target_id'], 'status': 'SUCCEEDED'},
            {'dataset_id': schedule, 'status': 'RUNNING'},
        ]
        with patch.object(verification, 'list_schedules', return_value=[row]), \
             patch.object(verification, 'ingest_jobs', return_value=jobs) as list_jobs:
            self.assertEqual(verification.schedule_handoff_status(actor, definitions),
                             {'total': 1, 'enabled': 0, 'jobs_observed': {'PIPELINE': 0, 'STORED': 1}})
            list_jobs.side_effect = ValueError('INGEST_METADATA_UNAVAILABLE')
            self.assertEqual(verification.schedule_handoff_status(actor, definitions)['jobs_observed']['STORED'], None)

    def test_pipeline_requires_pinned_version(self):
        with self.assertRaises(self.scheduler.SchedulerError):
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',
                                self.form(target_type='PIPELINE'))
        with patch.object(self.scheduler, '_rpc', return_value={'success': True}) as rpc:
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',
                                self.form(target_type='PIPELINE', pipeline_version=2))
            self.assertEqual(rpc.call_args.kwargs['PipelineVersion'], 2)

    def test_weekly_and_monthly_validations(self):
        with patch.object(self.scheduler, '_rpc', return_value={'success': True}):
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',
                                self.form(frequency='WEEKLY', week_day=7))
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',
                                self.form(frequency='MONTHLY', month_day=31))
        with self.assertRaises(self.scheduler.SchedulerError):
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',
                                self.form(frequency='MONTHLY', month_day=32))

    def test_multi_day_weekly_uses_one_mask(self):
        with patch.object(self.scheduler, '_rpc', return_value={'success': True}) as rpc:
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',
                                self.form(frequency='WEEKLY', week_days_mask=21))  # Senin, Rabu, Jumat
            self.assertEqual(rpc.call_args.kwargs['WeekDaysMask'], 21)
            self.assertIsNone(rpc.call_args.kwargs['WeekDay'])

    def test_daily_repeat_minutes_and_hourly(self):
        with patch.object(self.scheduler, '_rpc', return_value={'success': True}) as rpc:
            for interval in (30, 360):
                self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',
                                    self.form(frequency='DAILY', repeat_minutes=interval))
                self.assertEqual(rpc.call_args.kwargs['RepeatMinutes'], interval)

    def test_invalid_multi_week_and_repeat_values(self):
        bad = [self.form(frequency='WEEKLY', week_days_mask=0),
               self.form(frequency='WEEKLY', week_days_mask=128),
               self.form(frequency='WEEKLY', week_days_mask=3, week_day=2),
               self.form(frequency='DAILY', repeat_minutes=4),
               self.form(frequency='DAILY', repeat_minutes=1441),
               self.form(frequency='MONTHLY',month_day=15,repeat_minutes=30),
               self.form(frequency='INTERVAL',interval_minutes=60,time_of_day=None,repeat_minutes=15)]
        for form in bad:
            with self.assertRaises(self.scheduler.SchedulerError):self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',form)

    def test_rejects_bad_clock_and_low_interval(self):
        with self.assertRaises(self.scheduler.SchedulerError):
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',self.form(time_of_day='25:00'))
        with self.assertRaises(self.scheduler.SchedulerError):
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',self.form(frequency='INTERVAL',interval_minutes=1,time_of_day=None))

    def test_rejects_unknown_fields_and_non_boolean_enabled(self):
        with self.assertRaises(self.scheduler.SchedulerError):
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',self.form(password='bad'))
        with self.assertRaises(self.scheduler.SchedulerError):
            self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',self.form(enabled=1))

    def test_rejects_unauthorized_uuid_values(self):
        with patch.object(self.scheduler, '_rpc', return_value={'success': True}):
            with self.assertRaises(self.scheduler.SchedulerError):
                self.scheduler.save('397ebb69-2aab-4bb0-89b6-731c1b95ab13',self.form(target_id='../outside'))
            with self.assertRaises(self.scheduler.SchedulerError):
                self.scheduler.toggle('397ebb69-2aab-4bb0-89b6-731c1b95ab13','bad-id',True)


if __name__ == '__main__':
    unittest.main()
