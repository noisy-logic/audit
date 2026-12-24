-- Per-account choices of the person: a signature the page adds, and whether remote images load.
alter table accounts add column signature text not null default '';
alter table accounts add column remote_images text not null default 'ask'
  check (remote_images in ('ask', 'always'));

-- Whether the receiving server found the message's From domain authenticated (DMARC, or DKIM
-- aligned with it): the only messages whose sender's images may load by the person's choice.
alter table messages add column sender_verified boolean not null default false;

-- Senders whose remote images load for the person, by full From address.
create table sender_images (
  user_id text not null,
  address text not null,
  created_at timestamptz not null default now(),
  primary key (user_id, address)
);
