import {
  ArrowDownLeft,
  Check,
  Code2,
  FileText,
  FlaskConical,
  Inbox,
  Link2,
  SquareTerminal,
  UserRound,
} from 'lucide-react'

const demos = [
  {
    id: 'coding',
    name: 'Coding agent',
    icon: Code2,
    user: "Email me a summary when you've finished deploying.",
    agent: "Your deployment is complete. I've submitted the report for email delivery.",
    subject: 'Production deployment completed',
    intro: 'The release is ready for review.',
    points: ['All tests passed.', 'Production deployment successful.', 'Latest version is live.'],
    guide: '/use-cases/deployment-notifications/#section-3',
  },
  {
    id: 'research',
    name: 'Research agent',
    icon: FlaskConical,
    user: 'Email me the findings from today’s research.',
    agent: 'I’ve summarized the papers and submitted your research brief.',
    subject: 'Today’s research brief',
    intro: 'Three papers made the reading list.',
    points: [
      'Two studies report new evaluation results.',
      'One replication found a smaller effect.',
      'Methods and sources are linked in the report.',
    ],
    guide: '/use-cases/research-reports/#section-3',
  },
  {
    id: 'client',
    name: 'Client reporting',
    icon: FileText,
    user: 'Send this week’s progress report to the client channel.',
    agent: 'The weekly report is ready. I’ve published it to the approved client channel.',
    subject: 'Your weekly project update',
    intro: 'Here’s what changed this week.',
    points: [
      'The design review is complete.',
      'Two milestones are ready for approval.',
      'Next week’s delivery dates are included.',
    ],
    guide: '/use-cases/client-reporting/#section-3',
  },
  {
    id: 'personal',
    name: 'Personal assistant',
    icon: UserRound,
    user: 'Send a short briefing before my first meeting.',
    agent: 'I’ve sent your morning briefing and will check its delivery status.',
    subject: 'Your morning briefing',
    intro: 'A quick look at the day ahead.',
    points: [
      'Your first meeting starts at 9:30.',
      'The project brief is ready to review.',
      'Two follow-ups are on your list.',
    ],
    guide: '/use-cases/daily-digests/#section-3',
  },
]

export function Demo() {
  return (
    <section className="apub-demo-section" aria-label="Interactive delivery example">
      <div className="apub-demo-head">
        <div className="apub-kicker">
          <span className="apub-rule" /> Interactive demo
        </div>
        <h2>
          From prompt to inbox<span>.</span>
        </h2>
        <p>Choose an agent to see the request and the email it can produce.</p>
      </div>
      <fieldset className="apub-demo-box">
        <legend className="apub-sr-only">Example agent</legend>
        <div className="apub-demo-tabs">
          {demos.map(({ id, name, icon: Icon }, index) => (
            <label key={id}>
              <input
                type="radio"
                name="report-example"
                value={id}
                defaultChecked={index === 0}
                aria-controls={'example-' + id}
              />
              <Icon size={16} />
              {name}
            </label>
          ))}
        </div>
        {demos.map((current) => (
          <div className="apub-demo-body" key={current.id} id={'example-' + current.id}>
            <div className="apub-terminal">
              <div className="apub-pane-label">
                <SquareTerminal size={17} />
                Agent session
              </div>
              <div className="apub-speaker">You</div>
              <p className="apub-request">{current.user}</p>
              <div className="apub-speaker apub-reply-label">
                <ArrowDownLeft size={14} /> {current.name}
              </div>
              <p>
                {current.agent}
                <span aria-hidden="true" className="apub-cursor" />
              </p>
            </div>
            <div className="apub-inbox">
              <div className="apub-pane-label">
                <Inbox size={17} /> Email preview
              </div>
              <div className="apub-mail-body">
                <div className="apub-mail-by">
                  <img width="25" height="25" alt="" src="/brand/mark.svg" />
                  AgentPublish <span>to you</span>
                </div>
                <h3>{current.subject}</h3>
                <p>{current.intro}</p>
                <ul>
                  {current.points.map((text) => (
                    <li key={text}>
                      <Check size={14} />
                      {text}
                    </li>
                  ))}
                </ul>
                <a className="apub-demo-report-link" href={current.guide}>
                  <Link2 size={14} aria-hidden="true" /> View a sample report
                </a>
              </div>
            </div>
          </div>
        ))}
      </fieldset>
      <p className="apub-caption">
        Illustrative example. Switching agents previews a report without sending an email.
      </p>
    </section>
  )
}
