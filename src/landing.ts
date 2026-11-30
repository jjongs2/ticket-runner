/**
 * One Ticket's turn at the Landing: what it enters, gives up, and enters again.
 *
 * A turn rather than a bare pair of calls because a Ticket reaches the rebase
 * more than once — a fix Stage sends it back — and gives the Landing up on
 * paths that cannot know whether it ever got in. The turn remembers, so
 * entering twice and leaving what was never entered are both nothing.
 */
export interface LandingTurn {
  /**
   * Wait for the Landing, and hold it until {@link leave}. `waiting` is called
   * once, before the wait, where another Ticket holds the Landing, and never
   * where the turn walks straight in.
   */
  enter(waiting?: () => void): Promise<void>;
  /** Give the Landing up, so the Ticket that arrived next takes it. */
  leave(): void;
}

/**
 * The Landing: the stretch of a Ticket from its rebase to the pull of the Base
 * branch after its merge, which one Ticket is in at a time (ADR-0005).
 *
 * A Run has one and every Ticket it drives shares it, so the base branch cannot
 * move between a Ticket's rebase and its merge: what CI graded is what lands.
 * Turns are taken in arrival order — the Ticket that reaches the rebase first
 * lands first, whatever its number — and a Ticket that leaves the stretch for a
 * fix Stage, a hand-off or a Release gives its turn up rather than holding every
 * other Ticket behind a session nobody is waiting on.
 *
 * With one Ticket at a time nothing here is ever contended: the first
 * {@link LandingTurn.enter} of a Run resolves on the spot, and the Run makes the
 * same calls in the same order it always did.
 */
export class Landing {
  /**
   * The Ticket in the Landing right now, which the live status names for every
   * Ticket waiting behind it. Undefined while the Landing is empty.
   */
  private holding: number | undefined;

  /** Each waiting Ticket and what resumes it, in the order they arrived. */
  private readonly waiting: { ticket: number; resume: () => void }[] = [];

  /** The Ticket in the Landing right now, or nothing while it is empty. */
  get holder(): number | undefined {
    return this.holding;
  }

  /** `ticket`'s turn: what it enters, gives up, and enters again. */
  turn(ticket: number): LandingTurn {
    // Whether this Ticket is the one inside, which only its own turn knows:
    // the Landing itself names the holder, never which turn it came by.
    let inside = false;
    return {
      enter: async (waiting) => {
        if (inside) return;
        await this.take(ticket, waiting);
        inside = true;
      },
      leave: () => {
        if (!inside) return;
        inside = false;
        this.give();
      },
    };
  }

  private async take(ticket: number, waiting: (() => void) | undefined): Promise<void> {
    if (this.holding === undefined) {
      this.holding = ticket;
      return;
    }
    waiting?.();
    await new Promise<void>((resume) => this.waiting.push({ ticket, resume }));
  }

  private give(): void {
    // Handed straight to the Ticket that has waited longest rather than opened
    // to whoever asks next: a Landing left empty for a turn of the event loop
    // is one a Ticket arriving late could take ahead of the queue.
    const next = this.waiting.shift();
    this.holding = next?.ticket;
    next?.resume();
  }
}
