// This trusted harness is separate from user code. No unrestricted eval/exec is
// exposed to the submitted function; syntax and reachable calls are allowlisted.
export const pythonHarness = String.raw`
import ast, json, builtins, math, copy, contextlib, io
_allowed_nodes = set('Module FunctionDef arguments arg Return Assign AugAssign AnnAssign Expr If For While Break Continue Pass Name Load Store Constant List Tuple Dict Set Subscript Slice BinOp UnaryOp BoolOp Compare IfExp Call Attribute ListComp SetComp DictComp GeneratorExp comprehension keyword Add Sub Mult Div FloorDiv Mod USub UAdd Not And Or Eq NotEq Lt LtE Gt GtE In NotIn Is IsNot'.split())
_builtins = {k:getattr(builtins,k) for k in ('len','range','enumerate','zip','sorted','reversed','sum','min','max','abs','round','int','float','str','bool','list','tuple','dict','set','any','all','isinstance','print')}
_methods = set('append extend insert pop remove clear count index reverse sort copy lower upper strip split join replace startswith endswith keys values items get'.split())
class _ResourceLimit(Exception): pass
_ticks=0
def _tick():
    global _ticks
    _ticks+=1
    if _ticks>20000: raise _ResourceLimit('loop iteration budget exceeded')
    return True
def _range(*args):
    r=range(*args)
    if len(r)>10000: raise _ResourceLimit('range exceeds supported workload')
    return r
_builtins['range']=_range
def _multiply(a,b):
    if isinstance(a,(str,list,tuple)) and isinstance(b,int) and len(a)*max(0,b)>10000: raise _ResourceLimit('repetition exceeds supported workload')
    if isinstance(b,(str,list,tuple)) and isinstance(a,int) and len(b)*max(0,a)>10000: raise _ResourceLimit('repetition exceeds supported workload')
    if isinstance(a,int) and isinstance(b,int) and a.bit_length()+b.bit_length()>4096: raise _ResourceLimit('integer multiplication exceeds supported workload')
    return a*b
def _add(a,b):
    if isinstance(a,(str,list,tuple)) and isinstance(b,type(a)) and len(a)+len(b)>10000: raise _ResourceLimit('concatenation exceeds supported workload')
    return a+b
def _method(obj,name,*args,**kwargs):
    if isinstance(obj,list):
        if name in ('append','insert') and len(obj)>=10000: raise _ResourceLimit('list growth limit')
        if name=='extend':
            if not args or not isinstance(args[0],(list,tuple,str,range)): raise _ResourceLimit('extend requires a bounded sequence')
            if len(obj)+len(args[0])>10000: raise _ResourceLimit('list growth limit')
    if isinstance(obj,str) and name in ('replace','join'):
        if name=='replace' and len(obj)*max(1,len(args[1]) if len(args)>1 else 1)>10000: raise _ResourceLimit('string growth limit')
        if name=='join' and (not args or not isinstance(args[0],(list,tuple)) or sum(len(str(x))+len(obj) for x in args[0])>10000): raise _ResourceLimit('join requires a bounded sequence')
    return getattr(obj,name)(*args,**kwargs)
class _Limit(ast.NodeTransformer):
    def visit_Call(self,node):
        self.generic_visit(node)
        if isinstance(node.func,ast.Attribute):
            return ast.copy_location(ast.Call(func=ast.Name(id='_method',ctx=ast.Load()),args=[node.func.value,ast.Constant(node.func.attr),*node.args],keywords=node.keywords),node)
        return node
    def visit_AugAssign(self,node):
        self.generic_visit(node)
        if isinstance(node.op,(ast.Add,ast.Mult)):
            if not isinstance(node.target,ast.Name): raise ValueError('unsupported augmented assignment target')
            helper='_add' if isinstance(node.op,ast.Add) else '_multiply'
            return ast.copy_location(ast.Assign(targets=[node.target],value=ast.Call(func=ast.Name(id=helper,ctx=ast.Load()),args=[ast.Name(id=node.target.id,ctx=ast.Load()),node.value],keywords=[])),node)
        return node
    def visit_comprehension(self,node):
        self.generic_visit(node)
        node.ifs.insert(0,ast.Call(func=ast.Name(id='_tick',ctx=ast.Load()),args=[],keywords=[]))
        return node
    def visit_For(self,node):
        self.generic_visit(node)
        node.body.insert(0,ast.Expr(value=ast.Call(func=ast.Name(id='_tick',ctx=ast.Load()),args=[],keywords=[])))
        return node
    def visit_While(self,node):
        return self.visit_For(node)
    def visit_BinOp(self,node):
        self.generic_visit(node)
        if isinstance(node.op,(ast.Mult,ast.Add)): return ast.copy_location(ast.Call(func=ast.Name(id='_multiply' if isinstance(node.op,ast.Mult) else '_add',ctx=ast.Load()),args=[node.left,node.right],keywords=[]),node)
        return node
def _validate(code, fn):
    tree=ast.parse(code)
    if len(list(ast.walk(tree))) > 2500: raise ValueError('unsupported: syntax tree too large')
    if not tree.body or any(not isinstance(n,ast.FunctionDef) for n in tree.body): raise ValueError('unsupported: only function definitions are allowed')
    functions={n.name for n in tree.body}
    if fn not in functions: raise ValueError('unsupported: function not found')
    for n in ast.walk(tree):
        if type(n).__name__ not in _allowed_nodes: raise ValueError('unsupported syntax: '+type(n).__name__)
        if isinstance(n,ast.Name) and (n.id.startswith('_') or n.id in ('eval','exec','globals','locals','getattr','setattr','vars','dir','open','input','help','breakpoint','compile','memoryview','type','object','super','__import__')): raise ValueError('unsupported name: '+n.id)
        if isinstance(n,ast.FunctionDef):
            if n.name.startswith('_') or n.decorator_list or n.returns or n.args.defaults or n.args.kw_defaults or n.args.vararg or n.args.kwarg: raise ValueError('unsupported: decorators, defaults and annotations are excluded')
        if isinstance(n,ast.arg) and (n.arg.startswith('_') or n.annotation): raise ValueError('unsupported parameter')
        if isinstance(n,ast.Attribute) and (n.attr not in _methods or not isinstance(getattr(n,'ctx',None),ast.Load)): raise ValueError('unsupported attribute')
        if isinstance(n,ast.Call):
            if isinstance(n.func,ast.Name) and n.func.id not in functions and n.func.id not in _builtins: raise ValueError('unsupported call: '+n.func.id)
            if not isinstance(n.func,(ast.Name,ast.Attribute)): raise ValueError('unsupported indirect call')
        if isinstance(n,ast.Constant) and isinstance(n.value,(str,bytes)) and len(n.value)>2000: raise ValueError('unsupported literal size')
    return ast.fix_missing_locations(_Limit().visit(tree))
def _bounded(v,depth=0):
    if depth>8: raise _ResourceLimit('output nesting limit')
    if v is None or isinstance(v,(str,bool,int,float)):
        if isinstance(v,str) and len(v)>8000: raise _ResourceLimit('output size limit')
        if isinstance(v,float) and not math.isfinite(v): raise _ResourceLimit('non-finite output')
        if isinstance(v,int) and v.bit_length()>128: raise _ResourceLimit('integer output limit')
        return v
    if isinstance(v,(list,tuple)) and len(v)<=200: return [_bounded(x,depth+1) for x in v]
    if isinstance(v,dict) and len(v)<=50 and all(isinstance(k,str) for k in v): return {k:_bounded(x,depth+1) for k,x in v.items()}
    raise _ResourceLimit('unsupported output type or size')
class _Output(io.StringIO):
    def write(self,s):
        if self.tell()+len(s)>4000: raise _ResourceLimit('stdout limit')
        return super().write(s)
def run_case(payload):
    global _ticks
    _ticks=0
    p=json.loads(payload)
    try: tree=_validate(p['code'],p['functionName'])
    except Exception as e: return json.dumps({'status':'unsupported','error':str(e)[:500]})
    args=copy.deepcopy(p['case']['args'])
    oracle=p.get('oracle','none'); expected=None; applicable=False
    try:
        if oracle=='examples': expected=p['case']['expected']; applicable=True
        elif args:
            a=args[0]
            if oracle=='identity': expected=copy.deepcopy(a); applicable=True
            elif oracle in ('sorted','reversed','sum') and isinstance(a,list):
                if oracle=='reversed': expected=list(reversed(a)); applicable=True
                elif all(isinstance(x,(int,float)) and not isinstance(x,bool) for x in a):
                    expected=sorted(a) if oracle=='sorted' else sum(a); applicable=True
    except Exception: applicable=False
    scope={'__builtins__':dict(_builtins),'_multiply':_multiply,'_tick':_tick,'_add':_add,'_method':_method}
    output=_Output()
    try:
        with contextlib.redirect_stdout(output):
            exec(compile(tree,'<tutorial>','exec'),scope)
            value=_bounded(scope[p['functionName']](*args))
        expected=_bounded(expected)
        result={'status':'ok','actual':value,'stdout':output.getvalue(),'oracleApplicable':applicable,'expected':expected,'matches':applicable and json.dumps(value,sort_keys=True)==json.dumps(expected,sort_keys=True)}
        if len(json.dumps(result))>16000: raise ValueError('output serialization limit')
        return json.dumps(result)
    except Exception as e:
        return json.dumps({'status':'resource-limit' if isinstance(e,_ResourceLimit) else 'exception','exception':type(e).__name__,'error':str(e)[:500],'stdout':output.getvalue()[:4000]})
`;
