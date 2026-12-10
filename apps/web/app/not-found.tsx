import { ArrowLeft } from 'lucide-react'
import { AirmailArt, PublicShell } from '../components/public-site/shell'

export default function NotFound() {
  return (
    <PublicShell>
      <main id="main" className="apub-wrap apub-hero">
        <div className="apub-hero-copy">
          <h1>Page <em>not found</em></h1>
          <a className="apub-btn apub-primary" href="/">
            <ArrowLeft size={16} aria-hidden="true" /> Back to homepage
          </a>
        </div>
        <AirmailArt />
      </main>
    </PublicShell>
  )
}
