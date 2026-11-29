import { Reel } from '../kit.tsx';
import { HouseholdScene } from './Household.tsx';
import { LookScene } from './Look.tsx';
import { SyncScene } from './Sync.tsx';
import './settings.css.js';

/**
 * Settings as a reel: how Ledger looks in this window (`/settings`), and sync with the bank connections
 * (`/settings/banks`), and the household (`/settings/household`).
 */
export default function Settings() {
  return (
    <Reel routed>
      <LookScene />
      <SyncScene />
      <HouseholdScene />
    </Reel>
  );
}
