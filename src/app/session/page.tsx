/**
 * The session route.
 *
 * A server component whose only job is to fetch the deck and narrow it before it
 * crosses to the browser. The session itself is a client component, so without this
 * split the deck would have to be imported there, which is precisely how the whole
 * deck including the author-only notes ended up in the client bundle.
 */

import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';

import { assessmentHref } from '@/lib/assessments/paths';
import { nextStepAfterSession, preAssessmentRequired } from '@/lib/assessments/service';
import { mayOpenDeck, requireAssignedDeckPage } from '@/lib/auth/guard';
import { currentPerson } from '@/lib/auth/session';
import { toClientView } from '@/lib/deck';
import { DeckProvider } from '@/lib/deck-context';
import { DEFAULT_DECK_ID, loadStoredDeck } from '@/lib/decks/registry';
import { coverageOf, percentComplete } from '@/lib/roster/completion';
import { rosterStore } from '@/lib/roster/registry';
import { keytermsFor } from '@/lib/glossary';
import { liveGlossary } from '@/lib/glossary/store';
import { sessionsListing } from '@/lib/training/access';
import { SessionScreen } from './SessionScreen';

// The deck comes from storage now, so prerendering this would pin whichever deck
// existed at build time.
export const dynamic = 'force-dynamic';

interface SessionPageProps {
  searchParams: Promise<{ deck?: string }>;
}

export async function generateMetadata({ searchParams }: SessionPageProps): Promise<Metadata> {
  const { deck: requested } = await searchParams;
  // Asks who is signed in rather than reading blind. `generateMetadata` runs before
  // the page body and so outside its guard, so without this it would read a deck by
  // id for somebody with no right to it -- and now, with no customer to read it from.
  // And asks the page's own question, so a deck nobody gave this person, a draft in
  // particular, is not named in their tab before the page's 404.
  const viewer = await currentPerson();
  if (!viewer) return {};
  const deckId = requested?.trim() || DEFAULT_DECK_ID;
  if (!(await mayOpenDeck(viewer, deckId))) return {};

  const stored = await loadStoredDeck(viewer.orgId, deckId).catch(() => undefined);
  if (!stored) return {};
  const { meta } = stored.record;
  // A draft says so in the tab as well as on the page, since a tab is often all
  // somebody sees of a link they were sent.
  // An uploaded deck whose owner was never named carries the stand-in "your organisation",
  // which read as "Introduction to Data Centers | your organisation" in the tab (4 December
  // retest). Such a deck is named by its title alone.
  const owner = meta.owner.trim();
  const title = owner && owner.toLowerCase() !== 'your organisation' ? `${meta.title} | ${owner}` : meta.title;
  return { title: stored.status === 'published' ? title : `Draft: ${title}` };
}

export default async function SessionPage({ searchParams }: SessionPageProps) {
  const { deck: requested } = await searchParams;
  const deckId = requested?.trim() || DEFAULT_DECK_ID;

  /**
   * The gate, which is now real.
   *
   * This used to carry a comment explaining that a refusal would be theatre: with no
   * authentication, anybody who could open the session could open it whatever a
   * status check said, and a gate that can be walked around is worse than an honest
   * label. That reasoning was right and has expired — there is an identity to refuse
   * now, so a trainee gets a 404 for a deck nobody gave them.
   *
   * Technavious still passes, because previewing a deck before assigning it is exactly
   * what the review screen offers and this is where that preview lands. The draft banner
   * below is what tells them which they are looking at. A company administrator passes
   * for a published deck only: drafts are Technavious's.
   */
  const person = await requireAssignedDeckPage(deckId, `/session?deck=${deckId}`);

  // Somebody listed for a trainer-led session on this deck takes it in the room, on the
  // facilitator's screen, and their own device never records (AI-45). Being listed is what
  // assigned them the deck, so the check above lets them through, and the home page hides
  // this session from them for the same reason; a typed or bookmarked address must not
  // open the microphone either. Home is where their own steps are. Read as the home page
  // reads it, so the two agree, including that a listing that cannot be read hides nothing.
  if (person.role !== 'admin') {
    const inTheRoom = await sessionsListing(person)
      .then((sessions) => sessions.some((session) => session.deckId === deckId))
      .catch(() => false);
    if (inTheRoom) redirect('/');
  }

  // A deck id out of a URL is untrusted, and the store rejects an unusable one by
  // throwing. A bad link should be a 404, not a 500.
  const stored = await loadStoredDeck(person.orgId, deckId).catch(() => undefined);
  if (!stored) notFound();

  // The pre-session assessment comes first when the deck has one (AI-04), and this is
  // where that is enforced for the AI-led session: somebody who has not taken it is sent
  // to it rather than to the trainer. An administrator previewing the deck is not, since
  // the review screen links here to check what the trainer says.
  if (person.role !== 'admin' && (await preAssessmentRequired(person.orgId, person.id, deckId))) {
    redirect(assessmentHref('pre', deckId));
  }

  // What an earlier sitting left behind. Slide ids and one percentage: the weighting
  // that produced it stays on this side of the wire.
  //
  // Beside it, where the end of the session leads: the post-session assessment, then
  // feedback. Each opens only once the session is completed, which may happen during
  // this sitting, so the screen decides from what the progress replies say whether to
  // offer the link or say how far there is to go.
  //
  // And the live glossary, whose acronyms for this deck live transcription listens for.
  const [attempt, afterSession, glossary] = await Promise.all([
    rosterStore(person.orgId)
      .getAttempt(person.id, deckId)
      .catch(() => undefined),
    nextStepAfterSession(person.orgId, person.id, deckId).catch(() => null),
    liveGlossary(),
  ]);

  const resume = attempt
    ? {
        coveredSlideIds: attempt.covered.map((slide) => slide.slideId),
        lastSlideId: attempt.lastSlideId,
        percent: percentComplete(coverageOf(attempt)),
        complete: Boolean(attempt.completedAt),
      }
    : null;

  return (
    <DeckProvider
      deck={{ ...toClientView(stored.record), listenFor: keytermsFor(stored.record, glossary) }}
    >
      <SessionScreen
        reviewed={stored.status === 'published'}
        resume={resume}
        afterSession={
          afterSession && {
            step: afterSession.step,
            href: afterSession.href,
            label: afterSession.label,
          }
        }
      />
    </DeckProvider>
  );
}
