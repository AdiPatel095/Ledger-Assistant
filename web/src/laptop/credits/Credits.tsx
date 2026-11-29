import { useMemo, useState } from '@ledger/view';
import { CreditDialog } from '../../app/credits/Credits.tsx';
import '../../app/credits/credits.css.js';
import { fullDate, rememberAccount, rememberedAccount, tracksOf, useToday, type Track } from '../../app/credits/model.ts';
import { CardCreditMath, LocalDate, type CardCreditDashboard, type Transaction } from '../../core/index.ts';
import { useLedger } from '../../data/store.ts';
import { Icon } from '../../ui/kit.tsx';
import { Ledger, Reel, Scene, visit } from '../kit.tsx';
import { BenefitScene } from './Benefit.tsx';
import { OtherScene } from './Other.tsx';
import { ResetsScene } from './Resets.tsx';
import { YearScene } from './Year.tsx';
import './credits.css.js';

/** What every scene of the area reads: the card, its benefits across the year, and the benefit being looked at. */
export interface CreditsView {
  today: LocalDate;
  account: string;
  accounts: string[];
  choose: (account: string) => void;
  dashboard: CardCreditDashboard;
  /** The benefits that reset, soonest reset first. */
  tracks: Track[];
  /** The benefit the Benefit scene shows; null is the one with the most to lose soonest. */
  benefit: string | null;
  setBenefit: (id: string) => void;
  edit: (t: Transaction) => void;
}

/** The preset the benefits come from, and when it was checked against the card's terms. */
export function Terms() {
  const checked = LocalDate.parse(CardCreditMath.termsChecked);
  return (
    <span className="lt-cc-terms">
      <a href={CardCreditMath.termsURL} target="_blank" rel="noreferrer">Amex benefit terms</a>, checked {checked ? fullDate(checked) : CardCreditMath.termsChecked}
    </span>
  );
}

/**
 * Card credits as a reel: the year of American Express Platinum allowances as one length of money, what's
 * unused by the day it resets, one benefit with the credits counted toward it, and the credits that aren't
 * benefit allowances. A credit opens the shared editor.
 */
export default function Credits() {
  const data = useLedger((s) => s.data);
  const today = useToday();
  const [picked, setPicked] = useState(rememberedAccount);
  const [benefit, setBenefit] = useState<string | null>(null);
  const [editing, setEditing] = useState<Transaction | null>(null);
  const accounts = useMemo(() => CardCreditMath.platinumAccounts(data), [data]);
  const account = accounts.includes(picked) ? picked : accounts[0] ?? '';
  const dashboard = useMemo(() => CardCreditMath.dashboard(data, account, today), [data, account, today]);
  const tracks = useMemo(() => tracksOf(dashboard, today), [dashboard, today]);
  const choose = (name: string) => {
    setPicked(name);
    rememberAccount(name);
  };

  if (!account) {
    return (
      <Reel>
        <Scene id="none" name="Card credits" figure="–" caption="No Platinum card yet."
          aside={<button type="button" className="btn btn--primary" onClick={() => visit('settings', 'banks')}><Icon name="account_balance" />Open bank connections</button>}>
          <Ledger><p className="lt-cc-note small muted"><Terms /></p></Ledger>
        </Scene>
      </Reel>
    );
  }

  const view: CreditsView = { today, account, accounts, choose, dashboard, tracks, benefit, setBenefit, edit: setEditing };
  return (
    <>
      <Reel routed>
        <YearScene v={view} />
        <ResetsScene v={view} />
        <BenefitScene v={view} />
        <OtherScene v={view} />
      </Reel>
      {editing && <CreditDialog transaction={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
