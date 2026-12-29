-- v3.0.0 names tasks `engineering#142`, no longer `ENG-142`. Suggestions found under the old names
-- cannot be told apart from text that only looked like one, so they go; each issue offers its tasks
-- again when it next changes. Suggestions are found again, never typed in.
alter table suggestions rename column task_key to task_ref;
delete from suggestions where task_ref !~ '#';
