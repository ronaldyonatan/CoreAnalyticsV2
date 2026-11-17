import assert from 'node:assert/strict';
import test from 'node:test';
import { compileGraph } from '../src/dataStudio/graphPreview.ts';
import { pipelineDocument } from '../src/dataStudio/pipelineMetadata.ts';
const file={source_id:'11111111-1111-4111-8111-111111111111',name:'input.csv',reusable:true,columns:[{name:'id',type:'string'},{name:'amount',type:'integer'}]};
const destination={kind:'typesense',connection_id:'22222222-2222-4222-8222-222222222222',collection:'items',mode:'upsert',id_column:'id',mapping:{amount:'amount'},batch_size:100,alias:null};
const nodes=[{id:'file',position:{x:0,y:0},data:{label:'Input File',fileSource:file}},{id:'out',position:{x:300,y:0},data:{label:'Output Dataset',destination}}];
const edges=[{id:'edge',source:'file',target:'out'}];
test('file and destination remain references in persisted graph without credentials or file contents',()=>{
 const graph=compileGraph(nodes,edges);assert.deepEqual(graph.body.sources,[{id:'file',kind:'file',file_source_id:file.source_id,schema:file.columns}]);
 assert.deepEqual(graph.body.outputs[0].destination,destination);assert.deepEqual(graph.ports.file.main,['id','amount']);
 const saved=pipelineDocument(nodes,edges);assert.deepEqual(saved.nodes[0].data.fileSource,file);assert.deepEqual(saved.nodes[1].data.destination,destination);
 assert(!JSON.stringify(saved).includes('api_key'));assert(!JSON.stringify(saved).includes('password'));
});
test('file must have been uploaded before graph is runnable',()=>{assert.throws(()=>compileGraph([{...nodes[0],data:{label:'Input File'}},nodes[1]],edges));});
