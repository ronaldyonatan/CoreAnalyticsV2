const ts=require('typescript'),fs=require('fs'),react=require('react'),ssr=require('react-dom/server'),assert=require('node:assert/strict')
function load(file){
 const mod={}
 const src=fs.readFileSync('src/dataStudio/'+file,'utf8')
 new Function('exports','require',ts.transpileModule(src,{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText)(mod,id=>id==='./executiveModel'?model:id.startsWith('.')?{}:require(id))
 return mod
}
const model=load('executiveModel.ts'),View=load('ExecutiveKpi.tsx').default
const rows=[[9,1,1,2,3],[5,1,0,0,0],[10,2,1,0,3],[8,2,2,1,3]].flatMap((counts,i)=>counts.flatMap((n,j)=>Array(n).fill(j+1)).map((value,k)=>({series:'Metric '+i,dimension:'Unit '+k,value})))
const rules=model.defaults()
function render(data=rows,r=rules){
 return ssr.renderToStaticMarkup(react.createElement(View,{config:{dimension:'Plant',series:'Indicator',measure:'Result',properties:{intelligence:r}},result:{rows:data},details:false}))
}
for(const r of [rules,null]){
 const html=render(rows,r)
 assert(html.includes('29,6%'));assert(html.includes('38 dari 54'));assert.equal(html.match(/class="ek-col"/g).length,20);assert(html.includes('<details class="ek-details"'))
}
for(const kind in model.parts){
 const html=render(rows,{...rules,layout:{...rules.layout,sections:[model.section(kind)]}})
 assert.equal(html.includes('class="ek-orb"'),kind==='orb')
 if(kind==='single')assert.equal(html.match(/class="ek-col"/g).length,5)
}
assert.equal(model.score(80,{...rules,mode:'target',target:100}),3)
assert.equal(model.score(20,{...rules,mode:'threshold',lower:true,cuts:[40,30,20,10]}),4)
assert.equal(model.score(6,rules),null)
assert(render(rows,{...rules,story:'Test {BelowTarget} / {TotalAssessment}'}).includes('Test 38 / 54'))
assert(render([]).includes('Tidak ada penilaian'))
console.log('PASS renamed fields, legacy, summary, six components, scoring and narrative')
