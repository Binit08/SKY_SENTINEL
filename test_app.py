import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch
from fastapi.testclient import TestClient
import app


class LocalDatabase(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        old = app.DB
        self.addCleanup(setattr, app, 'DB', old)
        app.DB = tmp.name + '/test.sqlite'
        self.api = TestClient(app.app)
        self.addCleanup(self.api.close)


class Patrol(LocalDatabase):
    def setUp(self):
        super().setUp()
        self.url = '/missions/' + self.api.post('/missions',json={'threshold_s':2}).json()['id']

    def send(self,n,obj='person',track=7):
        return self.api.post(self.url+'/frames',json=dict(seq=n,object=obj,zone='gate',
                             raw_id=track,altitude_m=30,description=obj))

    def test_id_switch_and_retry(self):
        self.send(0)
        self.send(1)
        with ThreadPoolExecutor(4) as pool:
            results=list(pool.map(lambda _: self.send(2,track=8),range(4)))
        self.assertTrue(all(r.status_code==200 and len(r.json()['incidents'])==1 for r in results))
        self.assertEqual(len(self.api.get(self.url+'/frames').json()),3)

    def test_gap_pauses(self):
        for n,obj in enumerate(['person','person','unknown','person','person']):
            r=self.send(n,obj)
            self.assertEqual(len(r.json()['incidents']),int(n==4))

    def test_long_loss(self):
        for n in range(3):
            self.send(n)
        for n in range(3,6):
            self.send(n,'unknown')
        r=self.send(6).json()
        self.assertEqual(r['incidents'][0]['end_seq'],2)
        self.assertEqual(r['state']['observed_ms'],0)

    def test_retry_conflict_and_order(self):
        self.assertEqual(self.send(1).status_code,409)
        self.send(0)
        self.assertEqual(self.send(0,'truck').status_code,409)
        self.assertEqual(self.api.get(self.url).json()['frame']['object'],'person')

    def test_reentry(self):
        for n,obj in enumerate(['person']*3+['empty']+['person']*3):
            r=self.send(n,obj)
        self.assertEqual([i['alert_seq'] for i in r.json()['incidents']],[2,6])

    def test_search(self):
        for n,obj in enumerate(['person','truck','truck']):
            self.send(n,obj)
        rows=self.api.get(self.url+'/frames?object=truck&start_ms=1000&end_ms=2000').json()
        self.assertEqual([f['seq'] for f in rows],[1])

    def test_recovery_and_validation(self):
        self.send(0)
        self.assertEqual(self.api.post(self.url+'/frames',json={'seq':1}).status_code,422)
        with TestClient(app.app, cookies=self.api.cookies) as fresh:
            self.assertEqual(fresh.get(self.url).json()['cursor'],0)
        self.assertEqual(self.api.get('/missions/missing').status_code,404)

    def test_atomic_rollback(self):
        self.send(0)
        self.send(1)
        with app.transaction(True) as db:
            db.execute("CREATE TRIGGER fail BEFORE INSERT ON incidents BEGIN SELECT RAISE(ABORT,'failure'); END")
        with self.assertRaises(app.sqlite3.IntegrityError):
            self.send(2)
        self.assertEqual(self.api.get(self.url).json()['cursor'],1)
        self.assertEqual(len(self.api.get(self.url+'/frames').json()),2)


class ServerPatrol(LocalDatabase):
    def setUp(self):
        super().setUp()
        self.clock = self.enterContext(patch.object(app, 'clock_ms', return_value=0))
        self.url = self.create(self.api)

    def create(self, client, threshold=10):
        result = client.post('/missions', json={'scenario': 'north-gate-v1', 'threshold_s': threshold})
        self.assertEqual(result.status_code, 201)
        self.assertEqual(result.json()['frames'], [])
        return '/missions/' + result.json()['id']

    def tick(self, ms):
        self.clock.return_value += ms
        app.run_due()

    def test_independent_clients_and_thresholds(self):
        other = TestClient(app.app)
        self.addCleanup(other.close)
        second = self.create(other, 20)
        with ThreadPoolExecutor(2) as pool:
            responses = [pool.submit(client.post, url + '/start')
                         for client, url in [(self.api, self.url), (other, second)]]
            for result in responses:
                self.assertEqual(result.result().json()['cursor'], 0)
        for client, foreign in [(other, self.url), (self.api, second)]:
            for suffix in ['', '/frames']:
                self.assertEqual(client.get(foreign + suffix).status_code, 404)
            for action in ['start', 'pause', 'resume']:
                self.assertEqual(client.post(foreign + '/' + action).status_code, 404)
            fake = app.SCENARIOS['north-gate-v1'][1].model_dump()
            self.assertEqual(client.post(foreign + '/frames', json=fake).status_code, 404)
        self.tick(21000)
        self.assertEqual(other.get(second).json()['state']['observed_ms'], 15000)
        self.tick(3000)
        self.assertEqual(other.get(second).json()['incidents'], [])
        first = self.api.get(self.url).json()
        self.assertEqual(first['status'], 'complete')
        self.assertEqual(first['incidents'], [dict(mission=first['id'], start_seq=4,
                                                   alert_seq=16, end_seq=21)])
        trucks = other.get(second + '/frames?object=truck&start_ms=1000&end_ms=3000').json()
        self.assertEqual([f['seq'] for f in trucks], [1, 2])

    def test_only_server_can_supply_scripted_frames(self):
        fake = app.SCENARIOS['north-gate-v1'][0].model_dump()
        self.assertEqual(self.api.post(self.url + '/frames', json=fake).status_code, 409)
        self.assertEqual(self.api.post(self.url + '/resume').status_code, 409)
        self.assertEqual(self.api.get(self.url).json()['cursor'], -1)
        self.api.post(self.url + '/start')
        self.tick(12000)
        snapshot = self.api.get(self.url).json()
        self.assertEqual(snapshot['frames'], self.api.get(self.url + '/frames').json())
        self.assertEqual(snapshot['total_frames'], 25)
        self.assertEqual([f['seq'] for f in snapshot['frames']], list(range(13)))
        self.assertEqual([snapshot['frames'][i]['raw_id'] for i in (8, 9)], [7, 24])
        self.assertEqual(snapshot['frame']['object'], 'unknown')
        self.assertEqual(snapshot['state']['observed_ms'], 7000)

    def test_pause_resume_and_duplicate_ticks(self):
        self.api.post(self.url + '/start')
        self.tick(15000)
        paused = self.api.post(self.url + '/pause').json()
        self.assertEqual(paused['state']['observed_ms'], 9000)
        self.assertEqual(paused['incidents'], [])
        self.tick(60000)
        self.assertEqual(self.api.get(self.url).json(), paused)
        self.api.post(self.url + '/resume')
        self.tick(999)
        self.assertEqual(self.api.post(self.url + '/resume').json()['cursor'], 15)
        self.clock.return_value += 1
        with ThreadPoolExecutor(4) as pool:
            list(pool.map(lambda _: app.run_due(), range(4)))
        result = self.api.get(self.url).json()
        self.assertEqual(result['cursor'], 16)
        self.assertEqual(len(result['incidents']), 1)

    def test_restart_after_alert(self):
        with TestClient(app.app, cookies=self.api.cookies) as first:
            first.post(self.url + '/start')
            self.tick(16000)
            before = first.get(self.url).json()
            self.assertEqual(before['incidents'][0]['alert_seq'], 16)
        self.clock.return_value += 60000
        with TestClient(app.app, cookies=self.api.cookies) as fresh:
            self.tick(30000)
            self.assertEqual(fresh.get(self.url).json(), dict(before, status='interrupted'))
            fresh.post(self.url + '/resume')
            self.tick(1000)
            self.assertEqual(fresh.get(self.url).json()['cursor'], 17)
            self.tick(7000)
            after = fresh.get(self.url).json()
            self.assertEqual(after['status'], 'complete')
            self.assertEqual(after['frames'][:17], before['frames'])
            self.assertEqual(len(after['frames']), 25)
            self.assertEqual(after['incidents'], [dict(before['incidents'][0], end_seq=21)])
            self.assertEqual(fresh.post(self.url + '/resume').status_code, 409)

    def test_automatic_batch_rolls_back_and_retries(self):
        before = self.api.post(self.url + '/start').json()
        with app.transaction(True) as db:
            db.execute("CREATE TRIGGER fail BEFORE INSERT ON incidents BEGIN SELECT RAISE(ABORT,'failure'); END")
        with self.assertRaises(app.sqlite3.IntegrityError):
            self.tick(24000)
        self.assertEqual(self.api.get(self.url).json(), before)
        with app.transaction(True) as db:
            db.execute("DROP TRIGGER fail")
        app.run_due()
        result = self.api.get(self.url).json()
        self.assertEqual(len(result['frames']), 25)
        self.assertEqual(len(result['incidents']), 1)
