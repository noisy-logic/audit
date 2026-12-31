-- The models a provider listed when it was last tested, so an admin picks one instead of typing it.
alter table ai_providers add column models jsonb default '[]'::jsonb not null;
