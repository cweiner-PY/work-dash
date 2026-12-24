export default {
  version: 8,
  up(db) {
    db.exec(`
      UPDATE review_prs SET ready_offered = last_handled_at WHERE ready_offered IS NOT NULL;

      UPDATE review_prs SET phase = 'ready-to-test'
      WHERE phase = 'waiting-review' AND EXISTS (
        SELECT 1 FROM decisions
        WHERE subject = 'ready-to-test' AND answer = '"ready-to-test"'
          AND json_extract(question, '$.repo') = review_prs.repo
          AND json_extract(question, '$.prNumber') = review_prs.pr_number
      );
    `)
  },
}
