# A stand-in for the Claude API for tests: answers by calling CRM tools so the whole assistant loop can be checked offline.
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 3960
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['content-length'])))
        if self.headers.get('x-api-key') != 'test-key': return self.send(401, {'error': {'message': 'invalid x-api-key'}})
        msgs = body['messages']; last = msgs[-1]; q = last['content'] if isinstance(last['content'], str) else ''
        names = [t['name'] for t in body['tools']]
        if isinstance(last['content'], list):      # tool results came back: answer using them
            res = last['content'][0]['content']
            if '"draft' in json.dumps(msgs[-2]['content']) or 'Draft shown' in res:
                return self.send(200, self.msg([{'type': 'text', 'text': 'I drafted that for you.'}], 'end_turn'))
            data = json.loads(res); first = (data.get('invoices') or [{}])[0] if isinstance(data, dict) else {}
            return self.send(200, self.msg([{'type': 'text', 'text': f"You have **{data.get('count', 0)}** unpaid invoice(s).\n- [{first.get('number','')}]({first.get('link','')}) balance {first.get('balance','')}"}], 'end_turn'))
        if 'owes' in q: return self.send(200, self.msg([{'type': 'tool_use', 'id': 't1', 'name': 'list_invoices', 'input': {'status': 'unpaid'}}], 'tool_use'))
        if 'draft' in q.lower(): return self.send(200, self.msg([{'type': 'tool_use', 'id': 't2', 'name': 'draft_email', 'input': {'to_name': 'Sam', 'to_email': 'sam@seed-architects.test', 'subject': 'IT support for Seed Architects', 'body': 'Hi Sam,\n\nShort note.\n\nJason', 'prospect_id': 1}}], 'tool_use'))
        return self.send(200, self.msg([{'type': 'text', 'text': f"Tools available: {len(names)}. You asked: {q}"}], 'end_turn'))
    def msg(self, content, stop): return {'id': 'm', 'type': 'message', 'role': 'assistant', 'content': content, 'stop_reason': stop, 'usage': {'input_tokens': 1200, 'output_tokens': 80}}
    def send(self, code, obj):
        b = json.dumps(obj).encode(); self.send_response(code); self.send_header('content-type', 'application/json'); self.send_header('content-length', str(len(b))); self.end_headers(); self.wfile.write(b)
HTTPServer(('127.0.0.1', PORT), H).serve_forever()
