"""Local-only synthetic simulator. Not auth, blockchain, RAG or payment production."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json, csv, uuid, threading, copy, hashlib
ROOT=Path(__file__).resolve().parents[1]
class DemoError(Exception):
    def __init__(self,status,title): self.status,self.title=status,title
class Engine:
    def __init__(self):
        self.lock=threading.RLock(); self.seed=json.loads((ROOT/'17_SYNTHETIC_DATA/seed.json').read_text()); self.reset()
    def reset(self):
        self.state=copy.deepcopy(self.seed); self.state.update({k:[] for k in ['attendance','sparring','payments','posts','credentials']}); self.keys={}
    def actor(self,actor):
        a=next((a for a in self.seed['actors'] if a['id']==actor),None)
        if not a: raise DemoError(403,'Unknown demo persona')
        return a
    def execute(self,method,path,actor=None,body=None,key=None):
        with self.lock:
            return self._execute(method,path,actor,body or {},key)
    def _execute(self,method,path,actor,b,key):
        if method=='GET' and path=='/v1/health': return {'status':'ok','mode':'simulated'}
        a=self.actor(actor); tenant=a['tenant']; role=a['role']
        def scoped(k): return [x for x in self.state[k] if x['tenant']==tenant]
        def find(k,id):
            x=next((x for x in scoped(k) if x['id']==id),None)
            if x is None: raise DemoError(404,'Resource not found in tenant')
            return x
        def require(*roles):
            if role not in roles: raise DemoError(403,'Role denied')
        if method=='GET':
            if path=='/v1/students':
                require('instructor','owner','platform_admin'); return {'items':scoped('students')}
            if path=='/v1/demo/state':
                result={'persona':a,'mode':'simulated','sessions':scoped('sessions')}
                if role in ('owner','platform_admin'): result.update({k:scoped(k) for k in ['students','payments','products','plans']})
                if role=='instructor': result.update({k:scoped(k) for k in ['students','attendance','credentials']})
                if role=='guardian' and tenant=='org-demo-a': result['students']=[find('students','child-a')]
                if role in ('student','alumni') and tenant=='org-demo-a': result.update({'students':[find('students','student-a')],'sparring':[x for x in scoped('sparring') if x['student_id']=='student-a'],'credentials':[x for x in scoped('credentials') if x['student_id']=='student-a']})
                if role in ('student','alumni','instructor','owner','platform_admin'): result['posts']=scoped('posts')
                return copy.deepcopy(result)
            if path in ('/v1/techniques','/v1/articles'):
                with (ROOT/'17_SYNTHETIC_DATA'/ (path.rsplit('/',1)[-1]+'.csv')).open(encoding='utf-8') as f: return {'items':list(csv.DictReader(f)),'mode':'editorial_demo'}
        if method!='POST': raise DemoError(404,'Unknown route')
        if path=='/v1/demo/reset':
            require('platform_admin'); self.reset(); return {'mode':'simulated','reset':True}
        if path=='/v1/sensei/query':
            if not isinstance(b.get('question'),str) or not b['question'].strip(): raise DemoError(400,'Question required')
            return {'answer':'No hay corpus revisado disponible en esta demo local. No puedo dar una respuesta fundamentada.','citations':[],'abstained':True,'mode':'simulated'}
        if not key: raise DemoError(400,'Idempotency-Key required')
        fingerprint=hashlib.sha256(json.dumps(b,sort_keys=True).encode()).hexdigest(); scope=(actor,path,key)
        if scope in self.keys:
            old,res=self.keys[scope]
            if old!=fingerprint: raise DemoError(409,'Idempotency key conflict')
            return copy.deepcopy(res)
        item={'id':str(uuid.uuid4()),'tenant':tenant,'mode':'simulated'}
        if path=='/v1/attendance':
            require('instructor'); find('sessions',b.get('session_id'));find('students',b.get('student_id'))
            if any(x['session_id']==b['session_id'] and x['student_id']==b['student_id'] for x in scoped('attendance')): raise DemoError(409,'Attendance already recorded')
            item.update(session_id=b['session_id'],student_id=b['student_id'],status='confirmed_demo'); dest='attendance'
        elif path=='/v1/sparring':
            require('student'); rounds=b.get('rounds');minutes=b.get('minutes'); notes=b.get('notes')
            if type(rounds)!=int or type(minutes)!=int or not 0<=rounds<=30 or not 1<=minutes<=20 or not isinstance(notes,str) or len(notes)>2000: raise DemoError(400,'Invalid round data')
            item.update(student_id='student-a',rounds=rounds,minutes=minutes,notes=notes,visibility='private');dest='sparring'
        elif path=='/v1/payments':
            require('owner'); plan=find('plans',b.get('plan_id'));find('students',b.get('student_id'))
            item.update(student_id=b['student_id'],amount_minor=plan['price_minor'],currency=plan['currency'],status='succeeded_simulated',ledger=[{'debit_minor':plan['price_minor'],'credit_minor':0},{'debit_minor':0,'credit_minor':plan['price_minor']}]);dest='payments'
        elif path=='/v1/posts':
            require('student','instructor','alumni'); content=b.get('text')
            if not isinstance(content,str) or not 1<=len(content.strip())<=1000: raise DemoError(400,'Invalid post')
            item.update(text=content,author=actor,visibility='academy');dest='posts'
        elif path=='/v1/credentials':
            require('instructor');student=find('students',b.get('student_id'))
            if student['minor']: raise DemoError(403,'Minor issuance not implemented in mock')
            if b.get('belt') not in ['white','blue','purple','brown','black']: raise DemoError(400,'Invalid rank')
            item.update(student_id=student['id'],belt=b['belt'],status='mock_not_signed_not_anchored');dest='credentials'
        else: raise DemoError(404,'Not implemented in simulator')
        self.state[dest].append(item); self.keys[scope]=(fingerprint,copy.deepcopy(item));return copy.deepcopy(item)
ENGINE=Engine()
class Handler(BaseHTTPRequestHandler):
    def respond(self,status,data):
        raw=json.dumps(data,ensure_ascii=False).encode();self.send_response(status);self.send_header('Content-Type','application/json' if status<400 else 'application/problem+json');self.send_header('Cache-Control','no-store');self.end_headers();self.wfile.write(raw)
    def run_request(self,method):
        try:
            if method=='GET' and self.path=='/':
                raw=(ROOT/'13_UX_UI/prototype.html').read_bytes();self.send_response(200);self.send_header('Content-Type','text/html; charset=utf-8');self.end_headers();self.wfile.write(raw);return
            if method=='POST':
                size=int(self.headers.get('Content-Length','0'))
                if not 0<=size<=100000: raise DemoError(400,'Invalid body size')
                b=json.loads(self.rfile.read(size) or b'{}')
                if not isinstance(b,dict):raise DemoError(400,'Object required')
            else:b={}
            self.respond(200,ENGINE.execute(method,self.path,self.headers.get('X-Demo-Actor'),b,self.headers.get('Idempotency-Key')))
        except DemoError as e:self.respond(e.status,{'title':e.title,'status':e.status})
        except (ValueError,TypeError):self.respond(400,{'title':'Invalid request','status':400})
    def do_GET(self):self.run_request('GET')
    def do_POST(self):self.run_request('POST')
if __name__=='__main__':
    print('MAS simulated demo at http://127.0.0.1:8765 (local only)')
    ThreadingHTTPServer(('127.0.0.1',8765),Handler).serve_forever()
