import React, {useEffect, useRef, useState} from 'react';
import {ArrowUp, Workflow} from 'lucide-react';
import './agent-chat.css';

const suggestions = ['Explain this roof’s solar estimate', 'Show mission status', 'Run a site mission'];
const format = value => new Intl.NumberFormat('en-US', {maximumFractionDigits: 2}).format(value);

export default function AgentChat({state, mutate}) {
  const [messages, setMessages] = useState([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(null);
  const [starting, setStarting] = useState(false);
  const [runId, setRunId] = useState(null);
  const lock = useRef(false);
  const end = useRef(null);
  const site = state.property;
  const run = state.run;
  const latestEvent = state.events?.findLast(event => event.run_id === run.id);

  useEffect(() => { end.current?.scrollIntoView({block: 'nearest'}); }, [messages, run.status, run.phase]);

  function submit(value) {
    const prompt = value.trim();
    if (!prompt || lock.current) return;
    setDraft('');
    setPending(null);
    let reply;
    if (/^(please\s+)?(run|start|launch)\b/i.test(prompt) && /\b(mission|agents?|dispatch)\b/i.test(prompt)) {
      if (run.status === 'running') reply = 'A mission is already running. Follow its status below.';
      else {
        setPending({siteId: site.id, objective: prompt});
        reply = 'I can run the site assessment, dispatch planning, and policy verification for ' + site.name + '. Confirm to start the simulation.';
      }
    } else if (/\b(status|progress|latest run|mission)\b/i.test(prompt)) {
      reply = run.id ? 'The latest mission is ' + run.status + '.' +
        (latestEvent ? ' Latest step from ' + latestEvent.agent + ': ' + latestEvent.task + '.' : '') +
        (run.decision ? ' ' + run.decision : '') : 'No mission has run in this workspace yet.';
    } else if (/\b(solar|roof|yield|panels?|generation|power|estimate|capacity)\b/i.test(prompt)) {
      reply = site.name + ' has ' + site.panel_count + ' proposed panels totaling ' + format(site.capacity_kw) +
        ' kWp. The model estimates ' + format(site.daily_generation_kwh) + ' kWh for ' + site.measurement_date +
        ' using ' + site.source_name + '. ' + (site.model_basis || '');
    } else {
      reply = 'I can explain the selected roof’s solar estimate, report mission progress, or ask you to confirm a new site mission.';
    }
    setMessages(current => [...current, {role:'You', text:prompt}, {role:'Helios', text:reply}]);
  }

  async function confirm() {
    if (!pending || lock.current || run.status === 'running' || pending.siteId !== site.id) return;
    lock.current = true;
    setStarting(true);
    try {
      const result = await mutate('/api/agents/run', {
        mission:true, planning:'deterministic', site_id:pending.siteId, objective:pending.objective,
      });
      setRunId(result.run.id);
      setPending(null);
      setMessages(current => [...current, {role:'Helios', text:'Site mission started. I’ll show its progress here.'}]);
    } catch (error) {
      setMessages(current => [...current, {role:'Helios', text:error.message}]);
    } finally {
      lock.current = false;
      setStarting(false);
    }
  }

  return <main className="agent-chat">
    <header><p>{site.name} · Workspace assistant</p><h1>Agent Chat</h1><p>Ask about solar or run a site mission. This mode uses local rules and live workspace data.</p></header>
    <section className="agent-chat-thread" aria-label="Conversation" aria-live="polite">
      {messages.length ? messages.map((message, index) => <div className="agent-chat-message" data-role={message.role} key={index}><b>{message.role}</b><p>{message.text}</p></div>)
        : <div className="agent-chat-prompts">{suggestions.map(prompt => <button type="button" className="small-outline" key={prompt} onClick={() => submit(prompt)}>{prompt}</button>)}</div>}
      {pending && <div className="agent-chat-actions">
        <button type="button" className="gold-action" onClick={confirm} disabled={starting || run.status === 'running' || pending.siteId !== site.id}>{starting ? 'Starting…' : 'Confirm mission'}</button>
        <button type="button" className="small-outline" disabled={starting} onClick={() => setPending(null)}>Cancel</button>
        {pending.siteId !== site.id && <p>The selected site changed. Ask to start a new mission.</p>}
      </div>}
      {run.id && (run.id === runId || run.status === 'running') && <div className="agent-chat-progress" role="status">
        <b>Mission {run.status}{run.status === 'running' && run.phase ? ' · ' + run.phase : ''}</b>
        {latestEvent && <p>{latestEvent.agent} · {latestEvent.task}</p>}
        {(run.error || run.decision) && <p>{run.error || run.decision}</p>}
        <a href="#factory"><Workflow size={14} aria-hidden="true"/> Open Agent Factory</a>
      </div>}
      <div ref={end}/>
    </section>
    <form className="agent-chat-compose" onSubmit={event => {event.preventDefault();submit(draft);}}>
      <input aria-label="Message Helios" placeholder="Ask about this workspace…" maxLength={400} value={draft} onChange={event => setDraft(event.target.value)} />
      <button type="submit" className="gold-action" aria-label="Send message" disabled={!draft.trim() || starting}><ArrowUp size={18}/></button>
    </form>
  </main>;
}
