"""Deterministic offline tests for UTC/Moscow NBA calendar."""
import datetime as dt
import unittest
from src.espn_adapter import parse_scoreboard
from src.sync import scoreboard
from src.schedule_sync import UTC, TEAMS, assemble, fantasy_moscow_week, moscow_week, parse_events, segments

def event(i,stamp,home="BOS",away="NYK",season=2):
    return {"id":str(i),"date":stamp,"season":{"type":season},
            "status":{"type":{"state":"pre","completed":False}},
            "competitions":[{"competitors":[
                {"homeAway":"home","team":{"abbreviation":home}},
                {"homeAway":"away","team":{"abbreviation":away}}]}]}

class CalendarTests(unittest.TestCase):
    def test_moscow_sunday_to_monday(self):
        self.assertEqual(moscow_week("2026-10-25T20:30:00Z"),"2026-10-19")
        self.assertEqual(moscow_week("2026-10-25T21:00:00Z"),"2026-10-26")
        self.assertEqual(moscow_week("2026-10-26T11:59:00Z"),"2026-10-26")
        self.assertEqual(moscow_week("2026-10-26T12:00:00Z"),"2026-10-26")
        self.assertEqual(moscow_week("2027-03-14T22:30:00Z"),"2027-03-15")
    def test_fantasy_week_half_open_and_dst(self):
        for before,at,old,new in [
            ("2026-10-26T11:59:59Z","2026-10-26T12:00:00Z","2026-10-19","2026-10-26"),
            ("2026-11-30T11:59:59Z","2026-11-30T12:00:00Z","2026-11-23","2026-11-30"),
            ("2027-03-15T11:59:59Z","2027-03-15T12:00:00Z","2027-03-08","2027-03-15"),
        ]:
            self.assertEqual(fantasy_moscow_week(before),old)
            self.assertEqual(fantasy_moscow_week(at),new)
            self.assertEqual(moscow_week(before),new)
        with self.assertRaises(ValueError):fantasy_moscow_week("2026-11-30T15:00:00+03:00")
    def test_parse_season_and_zone_offsets(self):
        a=event(101,"2026-10-25T21:15:00Z")
        b=event(102,"2026-10-26T01:00:00-04:00")
        c=event(103,"2026-10-25T21:00:00Z",season=1)
        got=parse_events({"events":[a,b,c]})
        self.assertEqual(len(got),2)
        self.assertEqual(got[0]["msk_date"],"2026-10-26")
        self.assertEqual(got[1]["utc"],"2026-10-26T05:00:00Z")
        self.assertEqual([g["msk_week"] for g in got],["2026-10-26"]*2)
        self.assertEqual([g["fantasy_week_msk"] for g in got],["2026-10-19"]*2)
    def test_segments_no_missing_days(self):
        chunks=list(segments(length=12))
        self.assertEqual(chunks[0][0],dt.date(2026,10,20))
        self.assertEqual(chunks[-1][1],dt.date(2027,4,11))
        self.assertEqual(sum((b-a).days+1 for a,b in chunks),174)
    def test_cup_championship_only_excluded_in_all_espn_readers(self):
        final=event(999999,"2026-12-12T01:00:00Z","BOS","SA")
        semi=event(999998,"2026-12-09T01:00:00Z","BOS","ATL")
        same_pair_other_day=event(999997,"2026-12-13T01:00:00Z","SAS","BOS")
        other_pair_same_day=event(999996,"2026-12-12T02:00:00Z","NYK","CLE")
        events=[final,semi,same_pair_other_day,other_pair_same_day]
        for e in events:e["status"]["type"]["completed"]=True
        for parser in (parse_events,scoreboard,parse_scoreboard):
            with self.subTest(parser=parser.__name__):
                self.assertEqual({x["id"] for x in parser({"events":events})},
                                 {"espn_999998","espn_999997","espn_999996"})
        exclusions=[]
        self.assertEqual(parse_events({"events":[final]},excluded=exclusions),[])
        self.assertEqual(exclusions[0]["id"],"espn_999999")
        self.assertEqual(exclusions[0]["et_date"],"2026-12-11")
    def test_full_1230_schedule_plus_cup_final(self):
        teams=sorted(TEAMS);events=[]
        for i in range(82):
            day=dt.date(2026,10,20)+dt.timedelta(days=i*2)
            if day==dt.date(2026,12,11):day+=dt.timedelta(days=1)
            rotate=teams[i%30:]+teams[:i%30]
            events.extend(event(1+i*15+j,day.isoformat()+"T23:00:00Z",rotate[j],rotate[j+15]) for j in range(15))
        final=event(999999,"2026-12-12T01:00:00Z","SAS","BOS")
        result=assemble([{"events":events+[final]}])
        quality=result["completeness"]
        self.assertEqual(len(result["games"]),1230)
        self.assertEqual((quality["team_games_min"],quality["team_games_max"]),(82,82))
        self.assertEqual(quality["unassigned_or_unavailable_games"],0)
        self.assertEqual([x["id"] for x in quality["excluded_non_regular_season"]],["espn_999999"])
        unrelated=event(999998,"2026-12-12T02:00:00Z","NYK","CLE")
        with self.assertRaisesRegex(ValueError,"full-calendar validation failed|Duplicate matchup"):
            assemble([{"events":events+[final,unrelated]}])
        ambiguous=event(999997,"2026-12-12T03:00:00Z","BOS","SAS")
        with self.assertRaisesRegex(ValueError,"Ambiguous excluded"):
            assemble([{"events":events+[final,ambiguous]}])
    def test_truncated_feed_rejected(self):
        with self.assertRaisesRegex(ValueError,"full-calendar validation failed"):
            assemble([{"events":[event(1,"2026-10-20T19:00:00Z")]}])
    def test_calendar_1200_known_cup_unassigned(self):
        teams=sorted(TEAMS);days=[]
        for i in range(80):
            day=dt.date(2026,10,20)+dt.timedelta(days=i*2)
            rotate=teams[i%30:]+teams[:i%30]
            games=[event(i*15+j,day.isoformat()+"T23:00:00Z",rotate[j],rotate[j+15]) for j in range(15)]
            days.append({"events":games})
        result=assemble(days,dt.datetime(2026,10,23,tzinfo=UTC))
        self.assertEqual(len(result["games"]),1200)
        self.assertEqual(result["completeness"]["teams"],30)
        self.assertEqual(result["completeness"]["unassigned_or_unavailable_games"],30)
        self.assertEqual(result["completeness"]["fantasy_week_field"],"fantasy_week_msk")
        self.assertEqual(result["completeness"]["fantasy_week_starts"],"Monday 15:00 MSK")
        self.assertEqual(result["completeness"]["week_starts"],"Monday 00:00 MSK")
        for game in result["games"]:
            self.assertEqual(game["fantasy_week_msk"],fantasy_moscow_week(game["utc"]))
            self.assertEqual(game["msk_week"],moscow_week(game["utc"]))

if __name__=="__main__":unittest.main()
