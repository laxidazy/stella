"""Paired YouTube remote: publish state and accept only a guarded skip-ad RPC."""
import asyncio
import json
import logging
import sys
import threading
import time
from pyytlounge import YtLoungeApi, EventListener

logging.disable(logging.CRITICAL)  # Upstream debug logs can contain credentials.

def emit(kind, **data):
    print(json.dumps({"kind":kind, **data}),flush=True)

class Listener(EventListener):
    def __init__(self):
        self.revision=0
        self.ad_state="unknown"
        self.skip_enabled=False
        self.updated=0
        self.ad_key=None
        self.ad_sequence=0
        self.last_ad_time=0
        self.last_signal=0
        self.content_id=None
        self.ad_events=0
        self.playback_events=0
        self.last_ad_signal=0

    def update_ad(self,state,enabled,new_ad=False):
        self.last_signal=asyncio.get_running_loop().time()
        if new_ad or (state,enabled)!=(self.ad_state,self.skip_enabled):
            self.revision+=1
        self.ad_state=state
        self.skip_enabled=enabled
        self.updated=asyncio.get_running_loop().time()
        emit("ad",state=state,skipEnabled=enabled,revision=self.revision,adSequence=self.ad_sequence,newAd=new_ad)

    async def ad_state_changed(self,event):
        self.ad_events+=1
        self.last_ad_signal=asyncio.get_running_loop().time()
        if event.ad_state.name in ("AdSkipped","Stopped") or event.current_time<self.last_ad_time-1:
            self.ad_key=None
        self.last_ad_time=event.current_time
        self.update_ad(event.ad_state.name,event.is_skip_enabled)

    async def ad_playing_changed(self,event):
        self.ad_events+=1
        self.last_ad_signal=asyncio.get_running_loop().time()
        if event.content_video_id:
            self.content_id=event.content_video_id
        # Consecutive ads can expose the same state and enabled flag. Track the
        # new ad separately so a ready Next/Skip control is not treated as a
        # repeat of the previous ad. Identifiers remain private in this worker.
        key=(event.ad_video_id,event.content_video_id,event.ad_next_params)
        new_ad=key!=self.ad_key or event.current_time<self.last_ad_time-1
        if new_ad:
            self.ad_sequence+=1
        self.ad_key=key
        self.last_ad_time=event.current_time
        self.update_ad(event.ad_state.name,event.is_skip_enabled,new_ad)

    def update_playback(self,event):
        clock=asyncio.get_running_loop().time()
        self.last_signal=clock
        self.playback_events+=1
        video_id=getattr(event,"video_id",None)
        changed=bool(video_id and self.content_id and video_id!=self.content_id)
        if video_id:
            self.content_id=video_id
        active_ad=self.ad_state in ("Playing","Advertisement")
        # getNowPlaying can report the underlying content as Playing during an
        # ad. It is not an ad-ended event and must not erase a fresh Skip flag.
        # It also must not refresh ad freshness: the RPC retains its 10s guard.
        if changed or event.state.name in ("Stopped","Ended") or (not active_ad or clock-self.updated>=10) and event.state.name not in ("Advertisement","Starting","Buffering"):
            self.ad_key=None
            self.update_ad("none" if event.state.name=="Playing" else event.state.name,False)
        emit("playback",state=event.state.name)

    async def playback_state_changed(self,event):
        self.update_playback(event)

    async def now_playing_changed(self,event):
        self.update_playback(event)

    async def disconnected(self,event):
        self.update_ad("unknown",False)
        emit("disconnected")

async def read_commands(api,listener,inbox):
    while True:
        line=await inbox.get()
        if not line:
            return
        request=json.loads(line)
        if request.get("action")!="skipAd":
            emit("reply",id=request.get("id"),accepted=False,reason="unsupported")
            continue
        valid=(api.connected() and listener.skip_enabled
               and listener.ad_state in ("Playing","Advertisement")
               and request.get("revision")==listener.revision
               and asyncio.get_running_loop().time()-listener.updated<10)
        if not valid:
            emit("reply",id=request.get("id"),accepted=False,reason="ad_changed")
            continue
        accepted=await asyncio.wait_for(api.skip_ad(),10)
        emit("reply",id=request.get("id"),accepted=accepted)

async def monitor_health(api,listener,interval=2,timeout=5,stale_after=12,sleep=asyncio.sleep,now=None):
    # A non-null lounge session ID does not prove that its event stream is live.
    # Request fresh state without changing playback, and require incoming events.
    clock=now or asyncio.get_running_loop().time
    started=clock()
    while True:
        await sleep(interval)
        if not api.connected() or not await asyncio.wait_for(api.get_now_playing(),timeout):
            emit("failed",stage="health");return
        age=max(0,clock()-max(listener.last_signal,started))
        if age>=stale_after:
            emit("failed",stage="stale_events");return
        emit("health",lastSignalAgeMs=round(age*1000),adEvents=listener.ad_events,
             playbackEvents=listener.playback_events,
             eventStreamHealthy=True,
             lastAdSignalAgeMs=round((clock()-listener.last_ad_signal)*1000) if listener.last_ad_signal else None)

async def subscribe_events(api,sleep=asyncio.sleep):
    # A long-poll response can finish normally without the lounge session ending.
    # Resume that event stream instead of discarding the whole connected worker.
    while api.connected():
        await api.subscribe()
        if not api.connected():
            return
        emit("stream",state="resubscribing")
        await sleep(.25)

async def main():
    request=json.loads(sys.stdin.readline())
    listener=Listener()
    async with YtLoungeApi(request["name"],listener) as api:
        api.load_auth_state(request["auth"])
        if not await asyncio.wait_for(api.refresh_auth(),20):
            emit("failed",stage="refresh");return
        emit("auth",state=api.auth.serialize())
        if not await asyncio.wait_for(api.connect(),20):
            emit("failed",stage="connect");return
        subscription=asyncio.create_task(subscribe_events(api))
        commands=None
        health=None
        try:
            await asyncio.wait_for(api.get_now_playing(),10)
            inbox=asyncio.Queue()
            loop=asyncio.get_running_loop()
            def pump():
                while True:
                    line=sys.stdin.readline()
                    try:
                        loop.call_soon_threadsafe(inbox.put_nowait,line)
                    except RuntimeError:
                        return
                    if not line:
                        return
            threading.Thread(target=pump,daemon=True).start()
            emit("connected")
            commands=asyncio.create_task(read_commands(api,listener,inbox))
            health=asyncio.create_task(monitor_health(api,listener))
            done,_=await asyncio.wait([commands,subscription,health],return_when=asyncio.FIRST_COMPLETED)
            for task in done:
                task.result()
        finally:
            tasks=[task for task in (commands,subscription,health) if task]
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks,return_exceptions=True)
            # Closing Command Center must not send YouTube's terminate-session
            # command: it can return the TV to Home and interrupt its video.
            # The context manager only closes our HTTP connection.

if __name__=="__main__":
    try:
        asyncio.run(main())
    except Exception as error:
        emit("failed",stage="connection",errorType=type(error).__name__)
        sys.exit(1)
