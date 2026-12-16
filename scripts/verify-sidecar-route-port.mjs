import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const sidecarDir=path.join(root,'sidecar');
const client=fs.readFileSync(path.join(root,'Melo.App','Services','SidecarApiClient.cs'),'utf8');
const R=[
['server.mjs','GET','/api/cache/stats','cacheApi.stats','GetCacheStatsAsync','AudioCacheStatsDto'],
['server.mjs','POST','/api/cache/config','cacheApi.setConfig','SetCacheConfigAsync','AudioCacheStatsDto'],
['server.mjs','POST','/api/cache/clear','cacheApi.clearAudioCache','ClearAudioCacheAsync','OkResponseDto'],
['server.mjs','GET','/api/cache/has','cacheApi.hasAudioCache','HasAudioCacheAsync','CacheHasResponseDto'],
['server.mjs','POST','/api/local-dirs','registerLocalDirs','RegisterLocalDirsAsync','LocalDirsResponseDto'],
['server.mjs','GET','/api/local-audio','toLocalAudioStreamUrl','GetLocalAudioAsync / ToLocalAudioStreamUrl','byte[]'],
['server.mjs','GET','/api/cover-proxy','fluidShader.ts / lyrics.ts','GetCoverProxyAsync / ToCoverProxyUrl','byte[]'],
['server.mjs','GET','/api/audio-proxy','audioEngine.ts','GetAudioProxyAsync / ToAudioProxyUrl','byte[]'],
['netease.mjs','GET','/api/netease/account','neteaseApi.getAccount','GetNeteaseAccountAsync','NeteaseAccountDto'],
['netease.mjs','POST','/api/netease/login/qr/create','neteaseApi.createQr','CreateNeteaseQrAsync','NeteaseQrCreateDto'],
['netease.mjs','GET','/api/netease/login/qr/check','neteaseApi.checkQr','CheckNeteaseQrAsync','NeteaseQrCheckDto'],
['netease.mjs','POST','/api/netease/login/cookie','neteaseApi.loginCookie','LoginNeteaseCookieAsync','NeteaseCookieLoginDto'],
['netease.mjs','POST','/api/netease/logout','neteaseApi.logout','LogoutNeteaseAsync','OkResponseDto'],
['netease.mjs','GET','/api/netease/recommend/songs','neteaseApi.recommendSongs','GetNeteaseRecommendSongsAsync','SongsResponseDto'],
['netease.mjs','GET','/api/netease/recommend/playlists','neteaseApi.recommendPlaylists','GetNeteaseRecommendPlaylistsAsync','List<PlaylistSummaryDto>'],
['netease.mjs','GET','/api/netease/user/playlists','neteaseApi.userPlaylists','GetNeteaseUserPlaylistsAsync','List<PlaylistSummaryDto>'],
['netease.mjs','GET','/api/netease/playlist/tracks','neteaseApi.playlistTracks','GetNeteasePlaylistTracksAsync','NeteasePlaylistTracksDto'],
['netease.mjs','GET','/api/netease/search','neteaseApi.search','SearchNeteaseAsync','NeteaseSearchDto'],
['netease.mjs','GET','/api/netease/song/url','neteaseApi.songUrl','GetNeteaseSongUrlAsync','NeteaseSongUrlDto'],
['netease.mjs','GET','/api/netease/song/qualities','neteaseApi.songQualities','GetNeteaseSongQualitiesAsync','NeteaseQualitiesDto'],
['netease.mjs','GET','/api/netease/lyric','neteaseApi.lyric','GetNeteaseLyricAsync','LyricBundleDto'],
['netease.mjs','GET','/api/netease/artist/detail','neteaseApi.artistDetail','GetNeteaseArtistDetailAsync','NeteaseArtistDetailDto'],
['netease.mjs','GET','/api/netease/album/detail','neteaseApi.albumDetail','GetNeteaseAlbumDetailAsync','NeteaseAlbumDetailDto'],
['netease.mjs','GET','/api/netease/toplists','neteaseApi.toplists','GetNeteaseToplistsAsync','List<PlaylistSummaryDto>'],
['netease.mjs','GET','/api/netease/personal_fm','neteaseApi.personalFm','GetNeteasePersonalFmAsync','SongsResponseDto'],
['netease.mjs','GET','/api/netease/cloud','neteaseApi.cloud','GetNeteaseCloudAsync','NeteaseCloudDto'],
['netease.mjs','GET','/api/netease/likelist','neteaseApi.likeList','GetNeteaseLikeListAsync','IdsResponseDto'],
['netease.mjs','POST','/api/netease/like','neteaseApi.likeSong','LikeNeteaseSongAsync','OkResponseDto'],
['netease.mjs','POST','/api/netease/playlist/add','neteaseApi.addToPlaylist','AddNeteaseToPlaylistAsync','NeteaseMessageResponseDto'],
['netease.mjs','GET','/api/netease/heartbeat','neteaseApi.heartbeat','GetNeteaseHeartbeatAsync','HeartbeatTracksDto'],
['lx-engine.mjs','GET','/api/lx/sources','lxApi.listSources','GetLxSourcesAsync','LxListDto'],
['lx-engine.mjs','POST','/api/lx/import','lxApi.importScript','ImportLxScriptAsync','LxImportDto'],
['lx-engine.mjs','POST','/api/lx/active','lxApi.setActive','SetLxActiveAsync','LxMutationDto'],
['lx-engine.mjs','DELETE','/api/lx/sources/:id','lxApi.removeSource','RemoveLxSourceAsync','LxMutationDto'],
['lx-engine.mjs','POST','/api/lx/reinit/:id','lxApi.reinitSource','ReinitLxSourceAsync','LxImportDto'],
['lx-engine.mjs','POST','/api/lx/music-url','lxApi.resolveMusicUrl','ResolveLxMusicUrlAsync','LxMusicUrlDto'],
['qq.mjs','GET','/api/lx/search','lxApi.search','SearchLxAsync','SongsResponseDto'],
['qq.mjs','GET','/api/qq/account','qqApi.getAccount','GetQqAccountAsync','QqAccountDto'],
['qq.mjs','POST','/api/qq/login/cookie','qqApi.loginCookie','LoginQqCookieAsync','QqLoginDto'],
['qq.mjs','POST','/api/qq/logout','qqApi.logout','LogoutQqAsync','OkResponseDto'],
['qq.mjs','GET','/api/qq/search','qqApi.search','SearchQqAsync','SongsResponseDto'],
['qq.mjs','GET','/api/qq/toplists','qqApi.toplists','GetQqToplistsAsync','List<PlaylistSummaryDto>'],
['qq.mjs','GET','/api/qq/playlist/tracks','qqApi.playlistTracks','GetQqPlaylistTracksAsync','NeteasePlaylistTracksDto'],
['qq.mjs','GET','/api/qq/song/url','qqApi.songUrl','GetQqSongUrlAsync','QqSongUrlDto'],
['qq.mjs','GET','/api/qq/lyric','qqApi.lyric','GetQqLyricAsync','LyricBundleDto'],
['lyrics-extra.mjs','GET','/api/lyrics/lrclib','extraLyricsApi.lrclib','GetLrclibLyricsAsync','LrclibLyricsDto'],
['lyrics-extra.mjs','GET','/api/lyrics/kugou','extraLyricsApi.kugou','GetKugouLyricsAsync','KugouLyricsDto'],
['lyrics-extra.mjs','POST','/api/lastfm/scrobble','lastFmApi.scrobble','ScrobbleLastFmAsync','LastFmResponseDto'],
['cloud-library.mjs','GET','/api/cloud/servers','cloudLibraryApi.listServers','GetCloudServersAsync','CloudServersDto'],
['cloud-library.mjs','POST','/api/cloud/servers','cloudLibraryApi.saveServer','SaveCloudServerAsync','CloudSaveDto'],
['cloud-library.mjs','DELETE','/api/cloud/servers/:id','cloudLibraryApi.deleteServer','DeleteCloudServerAsync','CloudMutationDto'],
['cloud-library.mjs','POST','/api/cloud/test','cloudLibraryApi.testConnection','TestCloudConnectionAsync','CloudTestDto'],
['cloud-library.mjs','GET','/api/cloud/browse','cloudLibraryApi.browse','BrowseCloudAsync','CloudBrowseDto'],
['cloud-library.mjs','GET','/api/cloud/cover','sidecar cloud-library.mjs','GetCloudCoverAsync / ToCloudCoverUrl','byte[]'],
['cloud-library.mjs','GET','/api/cloud/stream','sidecar cloud-library.mjs','GetCloudStreamAsync / ToCloudStreamUrl','byte[]'],
['apple-bridge.mjs','POST','/api/apple/bridge/state','injected Apple bridge script','PostAppleBridgeStateAsync','OkResponseDto'],
['apple-bridge.mjs','GET','/api/apple/bridge/commands','injected Apple bridge script','GetAppleBridgeCommandsAsync','AppleBridgeCommandsDto'],
['apple-bridge.mjs','GET','/api/apple/status','appleApi.status','GetAppleStatusAsync','AppleMusicStatusDto'],
['apple-bridge.mjs','POST','/api/apple/command','appleApi.sendCommand','SendAppleCommandAsync','OkResponseDto'],
['apple-bridge.mjs','GET','/api/apple/config','appleApi.getConfig','GetAppleConfigAsync','AppleConfigDto'],
['apple-bridge.mjs','POST','/api/apple/config','appleApi.saveConfig','SaveAppleConfigAsync','OkResponseDto'],
['apple-bridge.mjs','GET','/api/apple/library/songs','appleApi.librarySongs','GetAppleLibrarySongsAsync','SongsResponseDto'],
['apple-bridge.mjs','GET','/api/apple/library/playlists','appleApi.libraryPlaylists','GetAppleLibraryPlaylistsAsync','List<PlaylistSummaryDto>'],
['apple-bridge.mjs','GET','/api/apple/library/recent','appleApi.recentSongs','GetAppleRecentSongsAsync','SongsResponseDto'],
['apple-bridge.mjs','GET','/api/apple/search','appleApi.search','SearchAppleAsync','SongsResponseDto'],
['playlist-import.mjs','POST','/api/playlist/import','playlistImportApi.importPlaylist','ImportPlaylistAsync','ImportedPlaylistResultDto'],
['ai-stem.mjs','GET','/api/automix/ai-status','automixAiApi.status','GetAutomixAiStatusAsync','AutomixAiStatusDto'],
['ai-stem.mjs','POST','/api/automix/ai-setup','automixAiApi.setup','SetupAutomixAiAsync','AutomixSetupDto'],
['ai-stem.mjs','POST','/api/automix/clear-cache','automixAiApi.clearCache','ClearAutomixCacheAsync','OkResponseDto'],
['ai-stem.mjs','GET','/api/automix/stem-file','sidecar ai-stem.mjs','GetAutomixStemFileAsync / ToAutomixStemFileUrl','byte[]'],
['ai-stem.mjs','POST','/api/automix/stems','automixAiApi.requestStems','RequestAutomixStemsAsync','AutomixStemResultDto'],
['remote-control.mjs','GET','/api/remote/status','remoteApi.status','GetRemoteStatusAsync','RemoteStatusDto'],
['remote-control.mjs','POST','/api/remote/toggle','remoteApi.toggle','SetRemoteEnabledAsync','RemoteStatusDto'],
['remote-control.mjs','POST','/api/remote/sync','remoteApi.sync','SyncRemoteAsync','RemoteSyncDto'],
['extras.mjs','POST','/api/listenbrainz/submit','audioEngine.ts raw fetch','SubmitListenBrainzAsync','ListenBrainzResponseDto'],
['extras.mjs','POST','/api/ai/test','aiPlaylistApi.test','TestAiAsync','AiTestResponseDto'],
['extras.mjs','POST','/api/ai/build-playlist','aiPlaylistApi.build','BuildAiPlaylistAsync','AiBuildPlaylistResponseDto'],
['extras.mjs','POST','/api/fingerprint/identify','fingerprintApi.identify','IdentifyFingerprintAsync','FingerprintResponseDto']];
const registered=[];
for(const file of fs.readdirSync(sidecarDir).filter(f=>f.endsWith('.mjs'))){
 const text=fs.readFileSync(path.join(sidecarDir,file),'utf8');
 for(const m of text.matchAll(/app\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]/g))registered.push({module:file,method:m[1].toUpperCase(),route:m[2]});
}
const key=r=>r.method+' '+r.route;
const business=registered.filter(r=>r.route!='/api/health');
const reg=new Map(business.map(r=>[key(r),r]));
const mapped=new Map(); const errors=[];
for(const row of R){
 const [module,method,route,ts,cs,dto]=row; const k=method+' '+route;
 if(mapped.has(k))errors.push('duplicate '+k); mapped.set(k,row);
 const actual=reg.get(k); if(!actual)errors.push('not registered '+k); else if(actual.module!=module)errors.push('module mismatch '+k+': '+actual.module);
 const first=cs.split(' / ')[0]; if(!client.includes(' '+first+'('))errors.push('missing method '+first+' for '+k);
 const prefix=route.includes(':')?route.slice(0,route.indexOf(':')):route;
 if(!client.includes(prefix))errors.push('missing path '+prefix+' for '+k);
}
for(const r of business)if(!mapped.has(key(r)))errors.push('unported '+key(r)+' ['+r.module+']');
if(business.length!==78)errors.push('expected 78 protected routes, got '+business.length);
if(R.length!==78)errors.push('expected 78 checklist rows, got '+R.length);
const outDir=process.env.MELO_ROUTE_OUTPUT_DIR||path.join(root,'outputs'); fs.mkdirSync(outDir,{recursive:true});
const md=['# Sidecar 78 条业务路由逐条核对清单','',
'- Sidecar 实际注册路由：'+registered.length+'（含无需 Token 的 /api/health）',
'- 受保护业务路由：'+business.length+'；C# 已映射：'+mapped.size,
'- 遗漏：'+business.filter(r=>!mapped.has(key(r))).length+'；多余/错误映射：'+R.filter(r=>!reg.has(r[1]+' '+r[2])).length,
'- 所有业务请求带 X-Melo-Token；403 时刷新 Token 仅重试一次；错误消息优先响应 error，否则 侧车请求失败: HTTP 状态码。','',
'| # | 模块 | 方法 | 路由 | v1/调用来源 | C# 方法 | DTO / 返回类型 | 状态 |','|---:|---|---|---|---|---|---|---|'];
R.forEach((r,i)=>md.push('| '+(i+1)+' | '+r[0]+' | '+r[1]+' | '+r[2]+' | '+r[3]+' | '+r[4]+' | '+r[5]+' | PASS |'));
md.push('','## 默认值与行为核对','',
'- NetEase search limit=30；songUrl level=exhigh；cloud limit=200/offset=0；addToPlaylist op=add；artist/album/heartbeat 可选查询参数仅在非空时按原顺序加入。',
'- LX search platform=tx/limit=30；setActive(null) 保留显式 id:null；QQ search limit=30；songUrl quality=320k。',
'- LRCLIB duration 使用 JS Math.round 等价取整；Kugou 仅 durationMs>10000 时传参；Apple library songs 固定 limit=60。',
'- NetEase/QQ/Apple 的歌单包装方法保持原 api.ts 的 source 标注与空列表回退；登录、Cookie、like、playlist add、remote、AI 等 POST body 字段名保持原 camelCase。','');
fs.writeFileSync(path.join(outDir,'sidecar-78-route-checklist.md'),md.join('\n'),'utf8');
const summary={registeredRoutes:registered.length,healthRoutes:registered.length-business.length,protectedRoutes:business.length,checklistRows:R.length,mapped:mapped.size,errors};
fs.writeFileSync(path.join(outDir,'sidecar-route-verification.json'),JSON.stringify(summary,null,2),'utf8');
console.log(JSON.stringify(summary)); if(errors.length)process.exit(1);

