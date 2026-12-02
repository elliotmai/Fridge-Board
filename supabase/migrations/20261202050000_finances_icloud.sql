-- Finances: iCloud Mail accounts (IMAP with an Apple app-specific password,
-- kept sealed in token_cipher like Gmail's refresh token).
alter table money.accounts drop constraint if exists accounts_provider_check;
alter table money.accounts add constraint accounts_provider_check check (provider in ('gmail', 'icloud'));
