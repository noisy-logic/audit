-- Doc positions are fractional-index keys meant to be compared byte by byte, but sibling lists were
-- sorted under the database collation (where 'l' sorts before 'V'), so a doc added last often got
-- the same key as a sibling. Every sibling list (docs under one parent, deleted ones included so a
-- restore cannot collide) that holds a duplicate or a malformed key gets fresh, evenly spaced keys
-- in the order people see: byte order, then creation time. Lists without a fault keep their keys.
with lists as (
  select e.parent_id
  from docs d
  join entities e on e.id = d.id
  group by e.parent_id
  having count(*) <> count(distinct d.position collate "C")
    or bool_or(d.position collate "C" !~ '^[0-9A-Za-z]*[1-9A-Za-z]$')
),
ranked as (
  select
    d.id,
    row_number() over (
      partition by e.parent_id
      order by d.position collate "C", e.created_at, d.id
    ) * (14776336 / (count(*) over (partition by e.parent_id) + 1)) as slot
  from docs d
  join entities e on e.id = d.id
  where e.parent_id in (select parent_id from lists)
)
-- Four base-62 digits in ASCII order, then 'V' so no key ends in the zero digit.
update docs
set position =
  substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (ranked.slot / 238328)::int % 62 + 1, 1)
  || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (ranked.slot / 3844)::int % 62 + 1, 1)
  || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', (ranked.slot / 62)::int % 62 + 1, 1)
  || substr('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz', ranked.slot::int % 62 + 1, 1)
  || 'V'
from ranked
where docs.id = ranked.id;
