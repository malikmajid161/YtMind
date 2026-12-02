import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {marked} from 'marked';
import {providerStep} from '../agents/browser-agent.js';
import {writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
const executablePath=process.env.TEST_BROWSER_EXE||'C:/Users/Admin/Documents/projects/Yt_Mind/app/artifacts/browsers/chromium-1248/chrome-win64/chrome.exe';
const code='def greet(name):\n    title = "hello"\n\n\n\n    return title + name\n';
const escape=t=>t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const fixtures=[
 {id:'headings-and-list',html:'<h2>Study plan</h2><p>This paragraph explains the source material with enough detail for a short overview excerpt.</p><ul><li>Read the chapter</li><li>Review the example</li></ul>',expect:{headings:1,lists:1}},
 {id:'python-spacing',html:'<h2>Python example</h2><pre><code class="language-python">'+escape(code)+'</code></pre>',expect:{headings:1,code:1},code},
 {id:'embedded-fence',html:'<pre><code class="language-markdown">```python\nprint("kept")\n```\n</code></pre>',expect:{code:1},code:'```python\nprint("kept")\n```\n'},
 {id:'table-links',html:'<table><thead><tr><th>Tool</th><th>Cost</th></tr></thead><tbody><tr><td><a href="https://example.test/a">Alpha</a></td><td>10 | 20</td></tr><tr><td>Beta</td><td>Free</td></tr></tbody></table>',expect:{tables:1,links:1}},
 {id:'reference-links',html:'<h3>Evidence</h3><p>Read <a href="https://example.test/paper?x=1&amp;y=2">the original paper</a> and <a href="https://example.test/data">the dataset</a>.</p>',expect:{headings:1,links:2}},
 {id:'ordered-steps',html:'<h2>Installation</h2><ol start="4"><li>Install tools</li><li>Run tests</li></ol>',expect:{headings:1,lists:1}},
 {id:'inline-code',html:'<p>Use <code>value`key</code> and <strong>keep the result</strong>.</p>',expect:{inline:1,bold:1}},
 {id:'hidden-chrome',html:'<h2>Visible answer</h2><button>Copy answer</button><p hidden>HIDDEN_SENTINEL</p><p aria-hidden="true">ARIA_SENTINEL</p><script>window.ignore=true</script><p>Only this visible paragraph belongs in the captured explanation and selected source excerpts.</p>',expect:{headings:1}},
 {id:'nested-provider',html:'<div class="font-claude-response-body"><h2>Nested answer</h2><p>Nested material should appear once in the capture.</p></div>',expect:{headings:1}},
 {id:'multilingual',html:'<h2>Explanation</h2><p>اردو متن remains unchanged. English code follows.</p><pre><code>const message = "سلام";\n</code></pre>',expect:{headings:1,code:1},code:'const message = "سلام";\n'},
];
const browser=await chromium.launch({headless:true,executablePath});
const page=await browser.newPage();const results=[];
try{
 for(const provider of ['claude','chatgpt'])for(const f of fixtures){
  const marker=provider==='claude'?'class="font-claude-response"':'data-message-author-role="assistant"';
  await page.setContent('<main><div data-message-author-role="user">USER_SENTINEL</div><article '+marker+'>'+f.html+'</article></main>');
  const captured=await page.evaluate(providerStep,{provider,phase:'read',baseline:0,latest:true});
  assert.ok(captured.markdown);assert.ok(!captured.markdown.includes('USER_SENTINEL'));assert.ok(!captured.markdown.includes('HIDDEN_SENTINEL'));assert.ok(!captured.markdown.includes('ARIA_SENTINEL'));assert.ok(!captured.markdown.includes('Copy answer'));
  const methods={plain:escape(captured.text).replace(/\n/g,'<br>'),plainAsMarkdown:marked.parse(captured.text),structured:marked.parse(captured.markdown)};
  const scores={};
  for(const [name,html]of Object.entries(methods)){
   scores[name]=await page.evaluate(({html,expected,code})=>{const d=document.createElement('div');d.innerHTML=html;const actual={headings:d.querySelectorAll('h1,h2,h3,h4,h5,h6').length,lists:d.querySelectorAll('ul,ol').length,tables:d.querySelectorAll('table').length,links:d.querySelectorAll('a[href^="http"]').length,code:d.querySelectorAll('pre code').length,inline:d.querySelectorAll('p code').length,bold:d.querySelectorAll('strong').length};return {retained:Object.entries(expected).reduce((n,[key,count])=>n+Math.min(actual[key],count),0),expected:Object.values(expected).reduce((a,b)=>a+b,0),codeExact:code==null?null:[...d.querySelectorAll('pre code')].some(c=>c.textContent===code)}},{html,expected:f.expect,code:f.code});
  }
  assert.equal(scores.structured.retained,scores.structured.expected,f.id+' lost structure');if(f.code)assert.equal(scores.structured.codeExact,true,f.id+' changed code');
  results.push({provider,fixture:f.id,rawCodeTextPresent:f.code==null?null:captured.text.includes(f.code.trimEnd()),scores});
 }
 await page.setContent('<article class="font-claude-response"><p>'+('long visible source text '.repeat(10000))+'</p></article>');const long=await page.evaluate(providerStep,{provider:'claude',phase:'read',latest:true});assert.equal(long.capture.truncated,true);
 const totals=Object.fromEntries(['plain','plainAsMarkdown','structured'].map(method=>{const retained=results.reduce((n,r)=>n+r.scores[method].retained,0),expected=results.reduce((n,r)=>n+r.scores[method].expected,0);return [method,{retained,expected,recall:retained/expected,codeExact:results.filter(r=>r.scores[method].codeExact===true).length,codeCases:results.filter(r=>r.scores[method].codeExact!==null).length}]}));
 const rawCodeText={present:results.filter(r=>r.rawCodeTextPresent===true).length,cases:results.filter(r=>r.rawCodeTextPresent!==null).length};
 const report={rawCodeText,metricNote:'codeExact measures a correctly reconstructed pre/code DOM block, not whether raw innerText retains the characters. Plain raw text can retain code characters without typed block boundaries.',date:'2026-10-27',scope:'20 synthetic cases (10 content fixtures x 2 provider selectors), plus a truncation test. Structure preservation only; no live provider quality or summary accuracy claims.',totals,results};await mkdir('artifacts',{recursive:true});await writeFile('artifacts/browser-structure-results.json',JSON.stringify(report,null,2));console.log(JSON.stringify(totals));
}finally{await browser.close()}
