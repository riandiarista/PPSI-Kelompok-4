UPDATE loan_transactions lt
   SET due_at = (
         (((lr.planned_end_at - INTERVAL '1 millisecond') AT TIME ZONE 'Asia/Jakarta')::date
           + TIME '16:00') AT TIME ZONE 'Asia/Jakarta'
       )
  FROM loan_requests lr
 WHERE lr.request_id = lt.request_id
   AND lt.transaction_status IN ('borrowed', 'overdue')
   AND lt.due_at = lr.planned_end_at;
