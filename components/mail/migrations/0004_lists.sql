-- Unread counts (the badge, folder lists) read only unread rows.
create index messages_unread on messages (view_folder_id) where not seen and not hidden;

-- JSON values were stored as JSON strings holding the JSON; store the values themselves.
update messages set recipients = (recipients #>> '{}')::jsonb where jsonb_typeof(recipients) = 'string';
update pending_actions set data = (data #>> '{}')::jsonb where jsonb_typeof(data) = 'string';
update drafts set to_addresses = (to_addresses #>> '{}')::jsonb where jsonb_typeof(to_addresses) = 'string';
update drafts set cc_addresses = (cc_addresses #>> '{}')::jsonb where jsonb_typeof(cc_addresses) = 'string';
update drafts set bcc_addresses = (bcc_addresses #>> '{}')::jsonb where jsonb_typeof(bcc_addresses) = 'string';
