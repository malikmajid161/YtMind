export const dashboardMarkup = `<div class="workflow-heading"><h2>Analyze this video</h2><span id="workflow-connection" role="status">Local service disconnected</span></div>
    <div class="workflow-run-access"><label>Saved workflows<select id="workflow-history"><option value="">Choose a saved run</option></select></label><button type="button" id="workflow-reconnect">Reconnect service</button></div>
    <details class="workflow-config"><summary>Workflow settings</summary>
      <p>The dashboard connects automatically when the paired local service is running. To start the service, run <code>npm run start:workflow</code> from the app folder.</p>
      <label class="check"><input id="workflow-semantic" type="checkbox">Multilingual vector retrieval (loads a local model)</label>
      <label class="check"><input id="workflow-nli" type="checkbox">Local NLI claim scoring (loads a larger model)</label>
      <label class="check"><input id="workflow-related-transcripts" type="checkbox">Retrieve up to three related public caption tracks for comparison</label>
      <button type="button" id="workflow-connect">Connect local service</button>
      <p>The local service reads provider keys from the app’s <code>.env.local</code> file.</p>
    </details>
    <div class="workflow-layout"><div class="workflow-primary"><nav class="workflow-tabs" role="tablist" aria-label="Intelligence tools">
      <button role="tab" aria-selected="true" aria-controls="workflow-live" id="tab-live" data-workflow-tab="live">Live Summary</button>
      <button role="tab" aria-selected="false" aria-controls="workflow-chat" id="tab-chat" data-workflow-tab="chat" tabindex="-1">AI Assistant</button>
      <button role="tab" aria-selected="false" aria-controls="workflow-analysis" id="tab-analysis" data-workflow-tab="analysis" tabindex="-1">Video Intelligence</button>
    </nav>
    <section id="workflow-live" role="tabpanel" aria-labelledby="tab-live">
      <div class="workflow-controls"><label>Workflow<select id="workflow-mode"><option value="summary">Video summary</option><option value="notes">Study notes</option><option value="full">Full intelligence review</option></select></label>
      <label>Answer language<select id="workflow-language"><option>English</option><option>Urdu</option><option>Roman Urdu</option></select></label>
      <button id="workflow-start" type="button">Analyze saved evidence</button></div>
      <p id="workflow-coverage">Caption and frame coverage will be measured when a workflow starts.</p>
      <details id="workflow-speakers">
        <summary>Speaker snapshots</summary>
        <p>Click a visible nameplate in the snapshot, then choose Suggest name. Lookup checks the label and captions and can send the snapshot to Google Vision.</p>
        <div class="workflow-speaker-controls"><button id="workflow-speaker-capture" type="button">Capture current frame</button><button id="workflow-speaker-update" type="button" disabled>Update summary</button></div>
        <div id="workflow-speaker-list"></div>
      </details>
    </section>
    <section id="workflow-chat" role="tabpanel" aria-labelledby="tab-chat" hidden>
      <div class="workflow-run-access"><label>Conversation<select id="workflow-thread"><option value="">New conversation</option></select></label><button type="button" id="workflow-new-thread">New conversation</button></div>
      <ol id="workflow-turns" aria-label="Conversation turns" hidden></ol>
      <label for="workflow-question">Ask about this video</label><textarea id="workflow-question" dir="auto" maxlength="8000" rows="4"></textarea>
      <button id="workflow-ask" type="button">Ask with evidence</button>
    </section>
    <section id="workflow-analysis" role="tabpanel" aria-labelledby="tab-analysis" hidden>
      <div class="analysis-actions"><button data-analysis="entities">People &amp; entities</button><button data-analysis="claims">Fact check</button><button data-analysis="related">Related discussions</button><button data-analysis="compare">Compare perspectives</button><button data-analysis="language">Language analysis</button><button data-analysis="notes">Key moments</button></div>
      <button data-analysis="interviews" aria-describedby="workflow-interview-privacy">Research speaker &amp; interviews</button>
      <p id="workflow-interview-privacy">Checks the speaker, statements and other interviews. Sends the current video frame to Google Vision if configured.</p>
      <button id="workflow-storyboard" type="button">Extract storyboard text</button>
      <p id="workflow-storyboard-status">English/Urdu OCR runs outside Chrome. Unavailable storyboards fall back to one live player frame.</p>
      <div id="workflow-findings"></div>
    </section>
    <article id="workflow-answer" aria-label="Source-grounded answer" dir="auto" hidden></article>
    <section id="workflow-preview" aria-label="Preliminary answer" hidden></section>
    <details id="workflow-claim-report" hidden><summary>Claim Evidence Report</summary><div id="workflow-claim-cards"></div></details>
    <details class="workflow-evidence" open><summary>Sources &amp; evidence</summary><p id="workflow-source-revision" hidden></p><div id="workflow-citations"><p>Timestamped references appear with the answer.</p></div><details id="workflow-selected-sources" hidden><summary>Evidence sent to analysis</summary><ol></ol></details></details>
    </div>
    <section class="workflow-monitor" aria-label="Live workflow graph">
      <div class="monitor-heading"><h2>Processing activity</h2><span id="workflow-stream-state">Idle</span></div>
      <div class="workflow-graph-shell"><div id="workflow-graph" class="workflow-graph"></div></div>
      <section id="workflow-stage-details" class="workflow-stage-details" aria-labelledby="workflow-stage-title" hidden>
        <div class="monitor-heading"><h3 id="workflow-stage-title" tabindex="-1"></h3><button type="button" id="workflow-stage-close">Close</button></div>
        <p id="workflow-stage-status"></p>
        <p id="workflow-stage-description"></p>
        <h4>Recorded steps</h4>
        <p id="workflow-stage-empty">No steps recorded for this stage yet.</p>
        <ol id="workflow-stage-events"></ol>
      </section>
      <p id="workflow-status" role="status" aria-live="polite">Choose an analysis to begin.</p>
      <div class="workflow-controls"><button id="workflow-cancel" disabled>Cancel workflow</button><button id="workflow-pause" disabled>Pause</button><button id="workflow-resume" disabled>Resume interrupted run</button><button id="workflow-export" disabled>Export execution record</button><button id="workflow-delete" disabled>Delete saved run</button></div>
      <h3>Execution record</h3>
      <ol id="workflow-events" aria-label="Execution record" tabindex="0"></ol>
    </section></div>
    `;
