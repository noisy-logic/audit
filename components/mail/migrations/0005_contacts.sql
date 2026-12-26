-- People the account's mail was from (outside Junk) or sent to: recipient suggestions.
create table contacts (
  account_id uuid not null references accounts (id) on delete cascade,
  address text not null,
  name text not null default '',
  uses integer not null default 1,
  last_at timestamptz not null,
  primary key (account_id, address)
);

insert into contacts (account_id, address, name, uses, last_at)
select account_id, address, (array_agg(name order by at desc))[1], count(*), max(at)
  from (
    select m.account_id, lower(m.from_address) as address, m.from_name as name, m.received_at as at
      from messages m join folders f on f.id = m.folder_id
     where coalesce(f.role, '') not in ('sent', 'drafts', 'junk', 'trash')
    union all
    select m.account_id, lower(r->>'address'), coalesce(r->>'name', ''), m.received_at
      from messages m join folders f on f.id = m.folder_id
     cross join lateral jsonb_array_elements(
       coalesce(m.recipients->'to', '[]') || coalesce(m.recipients->'cc', '[]') ||
       coalesce(m.recipients->'bcc', '[]')) r
     where f.role = 'sent'
  ) seen
 where address like '_%@_%' and length(address) <= 320
 group by account_id, address;
