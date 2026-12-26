-- When the current attempt began talking to the SMTP server: a recovered attempt that never got
-- that far cannot have sent anything.
alter table drafts add column smtp_started_at timestamptz;

-- Whether the server removes deleted messages (UIDPLUS) or can only mark them; null until known.
alter table accounts add column expunges boolean;
