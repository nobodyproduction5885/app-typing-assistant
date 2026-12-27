'use strict';

// Transport only: assertions and lifecycle decisions belong to edge-lifecycle.cjs.
// tools is the Codex functions.exec tools object, not a generic browser controller.
module.exports = async function runTypingEdge(bundle, tools, progress) {
  const core = { exports: {} };
  new Function('module', bundle.coreSource)(core);
  const quote = value => "'" + value.replaceAll("'", "''") + "'";
  const serverCommand = async action => {
    const result = await tools.exec_command({
      cmd: `node ${quote(bundle.identity.source.root + '/tests/browser/fixture-server.mjs')} ${action} ${quote(bundle.runDir)}`,
      workdir: bundle.identity.source.root, login: false, max_output_tokens: 1500,
    });
    if(result.exit_code !== 0)throw Error('Owned fixture server command failed.');
    return JSON.parse(result.output);
  };
  let receipt, editor;
  try {
    if(bundle.slice === 'editor') {
      const module = {exports:{}};new Function('module',bundle.editorSource)(module);editor=module.exports;
      bundle.fixture = await serverCommand('start');
    }
    receipt = await core.exports.run(bundle, {
    editor,
    progress,
    callTool: async (name, args) => {
      const tool = tools[`mcp__typing_edge_devtools__${name}`];
      if (typeof tool !== 'function') throw new Error(`Required typing-edge-devtools tool unavailable: ${name}`);
      return await tool(args);
    },
    });
  } catch {
    receipt ??= core.exports.createReceipt(bundle.identity,bundle.runId,undefined,bundle.slice);
    const group = bundle.slice === 'editor' ? receipt.editorChecks : receipt.checks;
    group[bundle.slice === 'editor' ? 'fixture_server' : 'browser_identity']={status:'BLOCKED',code:'bridge_execution',message:'Transport or owned server startup failed.',details:null};
  } finally {
    if(bundle.slice === 'editor') {
      let check;
      try {
        const details=await serverCommand('stop');
        const ok=details.closed && details.portReleased && details.reason==='requested';
        check={status:ok?'PASS':'BLOCKED',code:ok?'lease_closed':'lease_cleanup_unconfirmed',message:'',details};
        if(details.counts?.nonGet > 0)receipt.editorChecks.no_submission={status:'FAIL',code:'server_submission_attempt',message:'',details:{nonGet:details.counts.nonGet}};
      } catch {check={status:'BLOCKED',code:'server_cleanup_unconfirmed',message:'Owned lease shutdown was not confirmed.',details:null};}
      receipt.editorChecks.server_cleanup=check;progress?.({group:'editor',check:'server_cleanup',status:check.status,code:check.code});
    }
    receipt.completedAt=new Date().toISOString();receipt.status=core.exports.overall(receipt);
  }
  const pendingPath = bundle.runDir.replaceAll('\\', '/') + '/pending.json';
  const patch = '*** Begin Patch\n*** Add File: ' + pendingPath + '\n' +
    (JSON.stringify(receipt, null, 2) + '\n').split('\n').map(line => '+' + line).join('\n') + '\n*** End Patch';
  await tools.apply_patch(patch);
  const result = await tools.exec_command({
    cmd: `node ${quote(bundle.identity.source.root + '/tests/browser/edge-acceptance.mjs')} finalize --run-dir ${quote(bundle.runDir)}`,
    workdir: bundle.identity.source.root, login: false, max_output_tokens: 3000,
  });
  return { exitCode: result.exit_code, output: result.output };
};
