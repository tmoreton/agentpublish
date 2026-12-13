import { ArrowDown, ArrowRight, CheckCheck, Mail, Reply } from 'lucide-react'
import { reportPrompt } from '../../lib/public-site/agent-connection'
import { HeroSetupPrompt } from './copy'
import { AirmailArt } from './shell'

const examples = [
  {
    id: 'tests',
    label: 'Test results',
    sender: 'Coding agent',
    prompt: reportPrompt('When tests finish in this session, email me the results, failures and next step. If none ran, tell me here instead.'),
    subject: 'One test blocks the release',
    summary: 'Checkout added $12 shipping to a $75 order. The free shipping rule starts above $75, but the offer includes $75.',
    metrics: [['128', 'Tests run'], ['127', 'Passed'], ['1', 'Failed']],
    next: 'Change the threshold check to include $75. Rerun the checkout tests before releasing.',
    question: 'What else should we test near that threshold?',
    answer: 'Try $74.99, $75 and $75.01. Only the first order should include a shipping charge.',
  },
  {
    id: 'research',
    label: 'Research brief',
    sender: 'Research agent',
    prompt: reportPrompt('When this research ends, email me the evidence, uncertainties and next step. If this session has no findings, tell me here instead.'),
    subject: 'Shoppers look for saved items in the cart',
    summary: 'Three of five shoppers struggled to find saved items after signing in. Interview notes 02, 04 and 05 show they looked in the cart first.',
    metrics: [['5', 'Interviews'], ['3', 'Looked in cart'], ['2', 'Needed help']],
    next: 'Try a saved items link in the cart with five more shoppers. This small sample can’t tell us how common the problem is.',
    question: 'Where did the two people need help?',
    answer: 'Shoppers 02 and 05 needed help finding saved items in their profile. Shopper 04 found them after checking the cart.',
  },
]

const views = [
  { id: 'report', label: 'Report', icon: Mail },
  { id: 'receipt', label: 'Receipt', icon: CheckCheck },
  { id: 'reply', label: 'Optional reply', icon: Reply },
]

function SampleMail({ example }: { example: typeof examples[number] }) {
  return (
    <article className="apub-sheet" data-example={example.id}>
      <div className="apub-sender">
        <img src="/brand/mark.svg" width="23" height="23" alt="" />
        <strong>{example.sender}</strong> to you <time dateTime="09:14">9:14 AM</time>
      </div>
      <h2>{example.subject}</h2>
      <p>{example.summary}</p>
      <dl className="apub-totals">
        {example.metrics.map(([value, label]) => (
          <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
        ))}
      </dl>
      <h3>Next step</h3>
      <p>{example.next}</p>
      <label className="apub-next" htmlFor="show-receipt">
        Check the sample receipt <ArrowRight size={15} aria-hidden="true" />
      </label>
    </article>
  )
}

function SampleReceipt() {
  return (
    <article className="apub-sheet">
      <h2>Delivered to your mail server</h2>
      <ol className="apub-timeline">
        <li><time>09:14:02</time><div><h3>Queued</h3>AgentPublish accepted the report for sending.</div></li>
        <li><time>09:14:03</time><div><h3>Submitted</h3>The sending provider accepted the email.</div></li>
        <li><time>09:14:06</time><div><h3>Delivered</h3>The provider confirmed that your receiving mail server accepted the message.</div></li>
      </ol>
      <p className="apub-note">A receipt can’t tell you which folder the email reached or whether anyone read it.</p>
      <label className="apub-next" htmlFor="show-reply">
        See an optional reply <ArrowRight size={15} aria-hidden="true" />
      </label>
    </article>
  )
}

function SampleReply() {
  return (
    <article className="apub-sheet">
      <h2>Reply from your inbox</h2>
      <p>Enable replies for this agent first. Then reply from your approved address to a new personal report sent with immediate delivery.</p>
      {examples.map(({ id, question, answer }) => (
        <div className="apub-dialogue" key={id} data-example={id}>
          <div><h3>Your reply</h3><p>{question}</p></div>
          <div><h3>Agent’s next check</h3><p>{answer}</p></div>
        </div>
      ))}
      <p className="apub-note">The agent needs to check for replies on a later run or use a listener. A reply cannot start it on its own.</p>
      <a className="apub-next" href="/use-cases/email-replies/">Set up email replies <ArrowRight size={15} aria-hidden="true" /></a>
    </article>
  )
}

export function Demo() {
  return (
    <section className="apub-wrap apub-intro" aria-labelledby="report-title">
      <div>
        <div className="apub-kicker"><span className="apub-rule" /> For Codex and Claude Code</div>
        <h1 id="report-title">Get the results of your agent’s work <em>by email.</em></h1>
        <p className="apub-lead">Approve one agent to email you reports and check delivery receipts. It can’t read your mailbox or send mail as you.</p>
        <fieldset className="apub-choices">
          <legend className="apub-sr-only">Choose a report</legend>
          {examples.map(({ id, label }, index) => (
            <label key={id}>
              <input type="radio" name="report-example" value={id} defaultChecked={index === 0} aria-controls={'prompt-' + id + ' how-it-works'} />
              {label}
            </label>
          ))}
        </fieldset>
        {examples.map(({ id, prompt }) => (
          <div key={id} data-example={id}>
            <blockquote id={'prompt-' + id}>{prompt}</blockquote>
            <div className="apub-actions">
              <HeroSetupPrompt value={prompt} />
              <a href="#how-it-works">See sample <ArrowDown size={15} aria-hidden="true" /></a>
            </div>
          </div>
        ))}
        <p className="apub-paste">Paste into the Codex or Claude Code session doing the work.</p>
        <nav className="apub-protocols" aria-label="More setup options">
          <a href="/connect/">Connect your agent</a>
          <a href="/docs/mcp/">MCP</a>
          <a href="/docs/api/">REST API</a>
          <a href="/connect/#cli">CLI</a>
        </nav>
      </div>
      <section className="apub-sample" id="how-it-works" tabIndex={-1} aria-label="Interactive sample">
        <AirmailArt compact />
        <div className="apub-kicker">Interactive sample</div>
        <p className="apub-caption">This preview sends nothing.</p>
        <div className="apub-paper">
          <fieldset className="apub-choices">
            <legend className="apub-sr-only">Sample view</legend>
            {views.map(({ id, label, icon: Icon }, index) => (
              <label key={id}>
                <input type="radio" name="sample-view" id={'show-' + id} defaultChecked={index === 0} aria-controls={'sample-' + id} aria-label={label} />
                <Icon size={17} aria-hidden="true" /> {label}
              </label>
            ))}
          </fieldset>
          <div id="sample-report">{examples.map(example => <SampleMail key={example.id} example={example} />)}</div>
          <div id="sample-receipt"><SampleReceipt /></div>
          <div id="sample-reply"><SampleReply /></div>
        </div>
      </section>
    </section>
  )
}
