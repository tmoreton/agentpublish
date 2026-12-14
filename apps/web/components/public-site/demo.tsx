import { ArrowRight, ChevronDown } from 'lucide-react'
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
    summary: 'Checkout charged $12 for shipping on a $75 order. Fix the free shipping rule and rerun the test.',
    question: 'What else should we test near that threshold?',
    answer: 'Try $74.99, $75 and $75.01. Only the first order should include a shipping charge.',
  },
  {
    id: 'research',
    label: 'Research brief',
    sender: 'Research agent',
    prompt: reportPrompt('When this research ends, email me the evidence, uncertainties and next step. If this session has no findings, tell me here instead.'),
    subject: 'Shoppers look for saved items in the cart',
    summary: 'Three of five shoppers checked the cart first. Two needed help. Try adding a link to saved items there.',
    question: 'Where did the two people need help?',
    answer: 'Shoppers 02 and 05 needed help finding saved items in their profile. Shopper 04 found them after checking the cart.',
  },
]

export function Demo() {
  return (
    <section className="apub-wrap apub-intro" aria-labelledby="report-title">
      <div>
        <h1 id="report-title">Get the results of your agent’s work <em>by email.</em></h1>
        <p className="apub-lead">
          Paste the prompt into Codex or Claude Code. Approve your agent once to get reports
          without sharing your inbox.
        </p>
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
            <HeroSetupPrompt value={prompt} id={'prompt-' + id} />
          </div>
        ))}
      </div>
      <section className="apub-sample" id="how-it-works" aria-label="Email preview">
        <AirmailArt compact />
        <div className="apub-kicker">Email preview</div>
        <div className="apub-paper">
          {examples.map(({ id, sender, subject, summary }) => (
            <article key={id} data-example={id}>
              <div className="apub-sender">
                <img src="/brand/mark.svg" width="23" height="23" alt="" />
                <strong>{sender}</strong> to you
              </div>
              <h2>{subject}</h2>
              <p>{summary}</p>
            </article>
          ))}
          <details>
            <summary>Delivery receipt <ChevronDown size={16} aria-hidden="true" /></summary>
            <p>Your mail server accepted the report at 9:14 AM. The receipt can’t tell whether you read it.</p>
          </details>
          <details>
            <summary>Optional reply <ChevronDown size={16} aria-hidden="true" /></summary>
            {examples.map(({ id, question, answer }) => (
              <div key={id} data-example={id}>
                <p><strong>You</strong> {question}</p>
                <p><strong>Agent</strong> {answer}</p>
              </div>
            ))}
            <p>Enable replies first. Your agent sees new replies the next time it checks.</p>
            <a href="/use-cases/email-replies/">Set up email replies <ArrowRight size={15} aria-hidden="true" /></a>
          </details>
        </div>
      </section>
    </section>
  )
}
