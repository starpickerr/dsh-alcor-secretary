"""Synthetic-only regression checks for briefing prompt deduplication."""
import copy
import importlib.util
import json
from pathlib import Path
import sys
import unittest

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location('briefing_prompt_evaluation', ROOT / 'scripts/product/evaluate-briefing-prompts.py')
evaluation = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = evaluation
spec.loader.exec_module(evaluation)
from business.briefing.domain import generator


class PromptTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = json.loads((ROOT / 'product/tests/fixtures/briefing-prompts.json').read_text())
        cls.result, cls.requests = evaluation.run(generator, cls.fixture)

    def test_assignments_in_one_course_keep_individual_cards(self):
        from business.briefing.domain.models import SourceItem
        rows = [generator.SelectedCandidate(SourceItem(
            id=str(i), source='elearning', account_id='school', source_id=f'course:assignment:{i}',
            thread_id='same-course', sender='Course', title=f'Assignment {i}', snippet=f'Due date {i}',
            occurred_at='2026-11-09T00:00:00Z', url='',
            payload={'resource_type':'assignment', 'entity_id':f'course:assignment:{i}'}), 'action', 80)
            for i in (1, 2)]
        cards = generator._merge_threads(rows)
        self.assertEqual([row.item.id for row in cards], ['1', '2'])
        self.assertEqual([row.item.snippet for row in cards], ['Due date 1', 'Due date 2'])

    def test_selection_keeps_full_source_once_instead_of_a_second_preview(self):
        request = self.requests[0]
        self.assertEqual(len(request['entries']), 16)
        self.assertNotIn('candidates', evaluation.task_data(request))
        self.assertEqual(set(evaluation.task_data(request)), {'window_start', 'window_end'})
        entry = next(row for row in request['entries'] if row['id'] == 'assignment-tail')
        self.assertGreater(len(entry['body']), 2000)
        self.assertIn('2026年11月10日23:59', entry['body'][2000:])
        self.assertEqual(entry['metadata']['course_id'], 'course-physics')
        self.assertEqual(evaluation.model_prompt(request).count('末尾重要更新：'), 1)
        for row in self.fixture['rows']:
            entry = next(item for item in request['entries'] if item['id'] == row['id'])
            for key in ('source', 'account_id', 'source_id', 'thread_id', 'sender', 'sender_email', 'title', 'snippet', 'occurred_at', 'url'):
                self.assertEqual(entry[key], row[key])
            self.assertEqual(entry['body'], row['payload'].get('body') or row['snippet'])

    def test_writing_keeps_ordered_plan_and_all_selected_thread_members(self):
        request = self.requests[1]
        plan = evaluation.task_data(request)
        ids = ['task-overdue', 'mail-deadline', 'meeting-new', 'assignment-tail', 'calendar', 'bill-due',
               'injection', 'mail-keep-exception', 'source-rule-course', 'missing-date', 'grade', 'ambiguous']
        self.assertEqual(plan['expected_ids'], ids)
        self.assertEqual([row['id'] for row in plan['items']], ids)
        self.assertEqual([row['source_item_id'] for row in self.result['items']], ids)
        self.assertEqual(set(row['id'] for row in request['entries']),
                         set(row['id'] for row in self.fixture['rows'] if row['expected']['selected']))
        meeting = next(row for row in plan['items'] if row['id'] == 'meeting-new')
        self.assertEqual([row['id'] for row in meeting['members']], ['meeting-old', 'meeting-new'])
        for item in plan['items']:
            for row in [item, *item['members']]:
                self.assertNotIn('body_preview', row)
                self.assertNotIn('body_length', row)
        self.assertNotIn('read_briefing_source', request['task'])
        self.assertIn('阅读完整 body', request['task'])

    def test_existing_checkpoint_boundaries_are_preserved(self):
        data = dict(evaluation.scenarios(self.fixture))['multibatch_48']
        result, requests = evaluation.run(generator, data)
        selection = [r for r in requests if 'decisions' in r['schema']['properties']]
        writing = [r for r in requests if 'reports' in r['schema']['properties']]
        self.assertEqual([len(r['entries']) for r in selection], [20, 20, 8])
        self.assertEqual([len(evaluation.task_data(r)['items']) for r in writing], [15, 20, 1])
        self.assertEqual(len(result['items']), 36)
        self.assertEqual(len(result['mail']), 48)

    def test_transport_projection_does_not_mutate_plan(self):
        batch = [{'id': 'a', 'body_preview': 'body', 'body_length': 4, 'summary': 'summary',
                  'metadata': {'category': 'test'},
                  'members': [{'id': 'a', 'body_preview': 'body', 'body_length': 4, 'summary': 'summary'}]}]
        original = copy.deepcopy(batch)
        projected = generator.writing_items(batch)
        self.assertEqual(batch, original)
        self.assertEqual(projected, [{'id': 'a', 'summary': 'summary', 'metadata': {'category': 'test'},
                                      'members': [{'id': 'a', 'summary': 'summary'}]}])

    def test_empty_window_never_calls_model(self):
        result, requests = evaluation.run(generator, {**self.fixture, 'rows': []})
        self.assertEqual(requests, [])
        self.assertEqual(result['items'], [])

    def test_output_validation_is_not_relaxed(self):
        for payload in ({'decisions': []}, {'decisions': [{'id': 'a', 'selected': 'true', 'reason': 'x'}]},
                        {'decisions': [{'id': 'a', 'selected': True, 'reason': 'x', 'section': 'action', 'score': 101, 'summary': 'x'}]}):
            with self.assertRaises(ValueError):
                generator.validate_decisions(payload, ['a'])
        with self.assertRaises(ValueError):
            generator.validate_body({'body': 'body', 'source_item_ids': ['a'], 'reports': []}, ['a'])

    def test_estimate_matches_javascript_utf16_units(self):
        self.assertEqual(evaluation.estimate('😀😀😀'), 2)



class DailyEditionTests(unittest.TestCase):
    def setUp(self):
        from business.briefing.domain.models import SourceItem
        from business.briefing.domain.routing import routed_draft
        self.now = '2026-12-13T10:00:00Z'
        self.rows = [(SourceItem(id=i, source='plugin:'+i+':notices', account_id='test', source_id=i,
                                 thread_id='', sender='', title='Meet', snippet='Time changed', occurred_at=self.now,
                                 url='', payload={}), None) for i in ('a','b')]
        self.draft = lambda answers: routed_draft(self.rows, [], '2026-12-13', answers, {}, self.now,
            previous={'mail':[{'id':'a','source':'plugin:a:notices','account_id':'test','metadata':{'due_at':'2026-12-13T09:00:00Z','secret':'never send'}}],
                      'briefing':{'source_windows':{'plugin:a:notices:test':{'scope':'same'}}}},
            unchanged=set(), coverage=[{'source':'plugin:a:notices','account_id':'test','scope':'same'}])
        self.answer = {'decisions':[dict(id=i,selected=True,reason='relevant',summary='Meet',score=95,section='action') for i in ('a','b')],
                       'edition':{'headline':'会议时间调整','lead':'改到午后。','sections':[
                           {'heading':'重要变化','entries':[{'ids':['a','b'],'text':'下午两点开会。','suggestion':'提前准备材料。'}]}]}}

    def test_merges_in_the_newspaper_not_the_business_records(self):
        with self.assertRaises(generator.NeedModel) as request:
            self.draft([])
        self.assertIn('edition', request.exception.request['schema']['properties'])
        self.assertNotIn('never send',str(request.exception.request))
        result = self.draft([self.answer])
        self.assertEqual(result['title'],'会议时间调整')
        self.assertEqual(result['body'].count('下午两点开会。'),1)
        self.assertIn('AI 建议',result['body'])
        self.assertEqual(len(result['items']),2)
        self.assertEqual({card['payload']['_briefing_change'] for card in result['items']},{'new','updated'})

    def test_timing_and_previous_time_stay_with_the_selected_event(self):
        entry = self.answer['edition']['sections'][0]['entries'][0]
        entry.update(time='14:30',change='原定 15:30，地点不变。')
        body = self.draft([self.answer])['body']
        self.assertIn('**14:30**',body)
        self.assertIn('*原定 15:30，地点不变。*',body)
        self.assertNotIn('## 重要变化',body)
        entry['time']='明早'
        self.assertIn('**明早**', self.draft([self.answer])['body'])
        entry['time']='明早\n## 非法标题'
        with self.assertRaises(ValueError):
            self.draft([self.answer])

    def test_editorial_citations_must_cover_only_selected_items_exactly_once(self):
        for ids in (['a'],['a','a','b'],['a','b','unknown'],[]):
            self.answer['edition']['sections'][0]['entries'][0]['ids']=ids
            with self.assertRaises(ValueError):
                self.draft([self.answer])

    def test_plugin_metadata_is_local_and_cannot_choose_another_identity(self):
        for item,_ in self.rows:
            item.payload['briefing_decision'] = dict(id='spoofed',selected=True,section='fyi',reason='local policy',
                                                      score=40,summary='Updated',content='Public fact')
        result = self.draft([])
        self.assertEqual({row['decision']['id'] for row in result['mail']},{'a','b'})
        self.assertEqual(result['body'].count('Public fact'),1)

if __name__ == '__main__':
    unittest.main()
