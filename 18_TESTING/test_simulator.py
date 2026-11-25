import sys, unittest, csv, json
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'16_SIMULATORS'))
from demo_server import Engine, DemoError
class SimulatorTest(unittest.TestCase):
    def setUp(self): self.e=Engine()
    def call(self,p,a,b=None,k='k'):return self.e.execute('GET' if b is None else 'POST','/v1/'+p,a,b,k)
    def denied(self,code,fn):
        with self.assertRaises(DemoError) as ctx:fn()
        self.assertEqual(ctx.exception.status,code)
    def test_tenant_isolation(self):
        self.assertEqual([x['id'] for x in self.call('students','demo-other')['items']],['student-b'])
        self.denied(404,lambda:self.call('attendance','demo-instructor',{'session_id':'session-b','student_id':'student-a'}))
    def test_role_denial(self):self.denied(403,lambda:self.call('students','demo-student'))
    def test_unknown_actor(self):self.denied(403,lambda:self.call('students','fake'))
    def test_guardian_visibility(self):self.assertEqual([x['id'] for x in self.call('demo/state','demo-guardian')['students']],['child-a'])
    def test_private_diary(self):
        self.call('sparring','demo-student',{'rounds':5,'minutes':5,'notes':'private'})
        self.assertNotIn('sparring',self.call('demo/state','demo-instructor'))
    def test_attendance_idempotency(self):
        b={'session_id':'session-a','student_id':'student-a'}
        self.assertEqual(self.call('attendance','demo-instructor',b),self.call('attendance','demo-instructor',b))
        self.denied(409,lambda:self.call('attendance','demo-instructor',b,'different'))
    def test_payment_balance_and_idempotency(self):
        b={'plan_id':'plan-a','student_id':'student-a'};a=self.call('payments','demo-owner',b)
        self.assertEqual(a,self.call('payments','demo-owner',b));self.assertEqual(sum(x['debit_minor']-x['credit_minor'] for x in a['ledger']),0)
        self.assertEqual(len(self.call('demo/state','demo-owner')['payments']),1)
        self.denied(409,lambda:self.call('payments','demo-owner',{'plan_id':'plan-a','student_id':'child-a'}))
    def test_credential_mock_and_minor(self):
        b={'student_id':'student-a','belt':'purple'};self.assertEqual(self.call('credentials','demo-instructor',b)['status'],'mock_not_signed_not_anchored')
        self.denied(403,lambda:self.call('credentials','demo-student',b));self.denied(403,lambda:self.call('credentials','demo-instructor',{'student_id':'child-a','belt':'purple'},'m'))
    def test_ai_abstains(self):self.assertTrue(self.call('sensei/query','demo-student',{'question':'test'})['abstained'])
    def test_reset(self):
        self.call('posts','demo-student',{'text':'demo'});self.denied(403,lambda:self.call('demo/reset','demo-owner',{}));self.call('demo/reset','demo-platform_admin',{});self.assertEqual(self.call('demo/state','demo-student')['posts'],[])
    def test_seed_counts(self):
        self.assertEqual(len(self.call('techniques','demo-student')['items']),60);self.assertEqual(len(self.call('articles','demo-student')['items']),25)
    def test_decisions_and_backlog(self):
        def read(p):
            with (ROOT/p).open(encoding='utf-8') as f:return list(csv.DictReader(f))
        d=read('02_DECISIONS/decisions.csv');t=read('20_ROADMAP/traceability.csv');b=read('20_ROADMAP/backlog.csv');ids={x['id'] for x in b}
        self.assertEqual(len(d),154);self.assertEqual({x['id'] for x in d},{x['requirement'] for x in t});self.assertTrue(all(x['task'] in ids for x in t));self.assertEqual(len(read('13_UX_UI/screens.csv')),280)
        done=set();remaining={x['id']:set(filter(None,x['dependencies'].split(';'))) for x in b}
        while remaining:
            ready={k for k,v in remaining.items() if v<=done};self.assertTrue(ready,'Cycle or missing dependency');done|=ready
            for k in ready:del remaining[k]
    def test_contract_route_counts(self):
        spec=json.loads((ROOT/'07_API_CONTRACTS/openapi.json').read_text());self.assertEqual(spec['openapi'],'3.1.0');self.assertIn('/v1/attendance',spec['paths'])
if __name__=='__main__':unittest.main()
