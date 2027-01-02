"""Offline exact retry contract; source verification is not weakened."""
import tempfile
import unittest
from pathlib import Path
from public_final_retry import capture_verified_pair, RETRYABLE_CONFLICT, RETRY_DELAYS_SECONDS

class RetryTests(unittest.TestCase):
    def run_pair(self, outcomes, budget=None):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.direct=Path(self.temp.name);self.sources=[];self.attempts=[];self.delays=[]
        self.budget=list(RETRY_DELAYS_SECONDS) if budget is None else budget
        self.outcomes=iter(outcomes);self.verify_calls=[]
        def fetch(url,path,limit):
            assert not path.exists()
            path.write_text(url)
            return {'file':path.name,'url':url,'limit':limit}
        def verify(page,espn):
            self.verify_calls.append((page.name,espn.name))
            self.assertEqual(page.read_text(),'nba');self.assertEqual(espn.read_text(),'espn')
            value=next(self.outcomes)
            if isinstance(value,Exception):raise value
            return value
        return capture_verified_pair('0022600488',self.direct,'nba','espn',fetch,verify,
                                     self.sources,self.attempts,self.budget,self.delays.append)
    def test_recovery_refetches_both_and_preserves_initial_evidence(self):
        self.assertEqual(self.run_pair([ValueError(RETRYABLE_CONFLICT),('verified',)]),('verified',))
        self.assertEqual(self.delays,[15])
        self.assertEqual(len(self.sources),4)
        self.assertEqual(len({x['file'] for x in self.sources}),4)
        self.assertEqual([x['status'] for x in self.attempts],['rejected','verified'])
        self.assertEqual(self.budget,[45])
    def test_persistent_conflict_never_publishes(self):
        with self.assertRaisesRegex(ValueError,RETRYABLE_CONFLICT):
            self.run_pair([ValueError(RETRYABLE_CONFLICT)]*3)
        self.assertEqual(self.delays,[15,45])
        self.assertEqual(len(self.sources),6)
        self.assertTrue(all(x['status']=='rejected' for x in self.attempts))
    def test_no_retry_other_error_or_exhausted_global_budget(self):
        for error,budget in [(ValueError('PAGE_EXACT_FINAL_FIXTURE_MISMATCH'),[15,45]),
                             (ValueError('PAGE_INDEPENDENT_FINAL_SCORE_CONFLICT'),[15,45]),
                             (OSError('network failure'),[15,45]),
                             (ValueError(RETRYABLE_CONFLICT),[])]:
            with self.subTest(error=str(error),budget=budget):
                with self.assertRaises(type(error)):self.run_pair([error],budget)
                self.assertEqual(self.delays,[])
                self.assertEqual(len(self.sources),2)
    def test_exact_three_point_attempt_difference_uses_real_validator(self):
        # Jan 2 failure was an exact one-attempt discrepancy, not a score mismatch.
        # The synthetic fixture exercises the identical strict validator, then
        # receives a second mutually consistent pair, never a patched stat line.
        import copy
        import json
        from public_final_page import normalize_page, extract_page
        from test_public_final_page import fixture
        g,match,old,nba,espn=fixture()
        bad=copy.deepcopy(espn)
        bad['boxscore']['players'][0]['statistics'][0]['athletes'][0]['stats']=list(
            bad['boxscore']['players'][0]['statistics'][0]['athletes'][0]['stats'])
        bad['boxscore']['players'][0]['statistics'][0]['athletes'][0]['stats'][3]='0-1'
        with tempfile.TemporaryDirectory() as folder:
            sources=[];attempts=[];delays=[];budget=[15,45]
            def fetch(url,path,limit):
                if url=='nba':
                    path.write_text('<script id="__NEXT_DATA__">'+json.dumps(
                        {'props':{'pageProps':{'game':nba}}})+'</script>')
                else:
                    path.write_text(json.dumps(espn if '-retry' in path.name else bad))
                return {'file':path.name}
            def verify(page,other):
                return normalize_page(extract_page(page.read_bytes()),match,g,old,json.loads(other.read_text()))
            result=capture_verified_pair(match['id'],Path(folder),'nba','espn',fetch,verify,
                                         sources,attempts,budget,delays.append)
            self.assertEqual(result,normalize_page(nba,match,g,old,espn))
            self.assertEqual(delays,[15]);self.assertEqual(attempts[0]['reason'],RETRYABLE_CONFLICT)
            self.assertEqual(attempts[1]['status'],'verified')
    def test_clean_pair_does_not_wait(self):
        self.assertEqual(self.run_pair(['verified']),'verified')
        self.assertEqual(len(self.sources),2);self.assertEqual(self.delays,[])
        self.assertEqual(self.budget,[15,45])

if __name__=='__main__':unittest.main()
