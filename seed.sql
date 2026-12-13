CREATE TABLE public.mortgage (
  id integer PRIMARY KEY,
  borrower text NOT NULL,
  principal numeric(12,2) NOT NULL,
  rate numeric(5,3) NOT NULL,
  term_months integer NOT NULL,
  start_date date NOT NULL,
  is_fixed boolean NOT NULL,
  note text
);

INSERT INTO public.mortgage
SELECT i,
       'Borrower ' || i,
       100000 + (i - 1) * 2500,
       (ARRAY[6.250, 5.875, 6.500, 7.000])[(i - 1) % 4 + 1],
       (ARRAY[180, 240, 360])[(i - 1) % 3 + 1],
       date '2026-01-15' + (i - 1) * interval '1 month',
       i % 2 = 1,
       CASE i
         WHEN 101 THEN 'paid early, no penalty'
         WHEN 102 THEN 'marked "paid"'
         WHEN 103 THEN E'line one\nline two'
         WHEN 104 THEN ''
       END
FROM generate_series(1, 104) AS series(i);
