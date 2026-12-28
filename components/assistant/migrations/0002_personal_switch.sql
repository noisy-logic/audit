-- Each person's own switch: off, nothing of AI shows for them but the switch itself.
alter table ai_user_preferences add column enabled boolean default true not null;
