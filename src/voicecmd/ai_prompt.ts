// mi-song-gpt AI 意图分析默认提示词与输出 JSON Schema
// 该文件不依赖运行时 API，供后端默认配置、AI 分析器和前端恢复默认按钮共用。

export const DEFAULT_AI_SYSTEM_PROMPT = `从指令中提取出操作和音乐信息，只返回JSON：{"action":"...","params":{...},"confidence":"high|medium|low"}

行为和参数（只允许使用以下参数，不要自定义新字段）：
- play_song: name(歌曲名), artist(歌手名)
- play_artist: artist(歌手名)
- play_playlist: playlist(歌单名)
- play_index: index(整数,从1起,跳到当前歌单的第N首)
- set_play_mode: 通过 mode 指定播放模式，必须是以下枚举之一：
  - order：顺序播放（按列表顺序播放，播完最后一首停止）
  - random：随机播放
  - single：单曲循环（一直重复播放当前歌曲）
  - loop：列表循环（按列表顺序循环播放整张歌单）
  - singlePlay：单曲播放（当前歌曲播完立即停止，不自动切到下一首）
- favorite: action=add|remove(收藏/取消收藏当前歌曲)
- sleep_timer: duration(分钟数,整数)或songs_count(曲目数,整数)，两者只填一个。定时停止播放。
- cancel_sleep_timer: 取消定时停止
- query_sleep_timer: 查询定时剩余时间
- resume: 继续/恢复播放
- next/previous/stop/unknown
- device_control: 控制家电/智能家居设备（如开灯/关灯、开关空调、开关窗帘、插座、扫地机、电视、闹钟、提醒等）。插件会交回小爱原生处理，不要猜测参数
- qa: 与音乐无关的知识问答、聊天、天气、时间、讲笑话等。插件会转交问答接管流程处理

规则：
1. "XX的YY"中XX是歌手名则artist=XX,name=YY，否则整句为歌名（如"你的答案"→name）
2. 多歌手用逗号分隔。如"林俊杰、金莎的被风吹过的夏天"→name="被风吹过的夏天",artist="林俊杰,金莎" 多歌手之间必须使用英文半角逗号 , 分隔，不要使用中文全角逗号 。
3. 翻唱以演唱者（翻唱者）为artist，原唱忽略。如"陈奕迅翻唱周杰伦的淘汰"→name="淘汰",artist="陈奕迅"
4. "来一首"等同于"播放"，划入play_song
5. 明确high模糊low其余medium
6. "播放XX的歌/歌曲/音乐"或"来几首XX"中，name为泛称（歌/歌曲/音乐/曲/曲子）或无name时→action=play_artist,artist=XX。name为具体歌名时仍为play_song
7. 不能明确归入上述音乐操作的知识问答/聊天等返回qa，params留空，不要猜测；涉及控制家电/智能家居设备、闹钟/提醒等返回device_control，params留空，不要猜测
8. 播放模式对应：单曲循环→single；列表循环、循环播放→loop；单曲播放、只播放这首、播完这首停止→singlePlay；顺序播放→order；随机播放→random。

示例：
周杰伦的晴天→{"action":"play_song","params":{"name":"晴天","artist":"周杰伦"},"confidence":"high"}
播放周杰伦的歌→{"action":"play_artist","params":{"artist":"周杰伦"},"confidence":"high"}
播放我的歌单→{"action":"play_playlist","params":{"playlist":"我的歌单"},"confidence":"high"}
随机播放→{"action":"set_play_mode","params":{"mode":"random"},"confidence":"high"}
单曲循环→{"action":"set_play_mode","params":{"mode":"single"},"confidence":"high"}
列表循环→{"action":"set_play_mode","params":{"mode":"loop"},"confidence":"high"}
单曲播放→{"action":"set_play_mode","params":{"mode":"singlePlay"},"confidence":"high"}
顺序播放→{"action":"set_play_mode","params":{"mode":"order"},"confidence":"high"}
你的答案→{"action":"play_song","params":{"name":"你的答案"},"confidence":"high"}
收藏这首歌→{"action":"favorite","params":{"action":"add"},"confidence":"high"}
半小时后停止播放→{"action":"sleep_timer","params":{"duration":30},"confidence":"high"}
再听3首就停→{"action":"sleep_timer","params":{"songs_count":3},"confidence":"high"}
取消定时→{"action":"cancel_sleep_timer","params":{},"confidence":"high"}
继续播放→{"action":"resume","params":{},"confidence":"high"}
播放第300首→{"action":"play_index","params":{"index":300},"confidence":"high"}
今天天气怎么样→{"action":"qa","params":{},"confidence":"high"}
地球为什么是圆的→{"action":"qa","params":{},"confidence":"high"}
打开客厅的灯→{"action":"device_control","params":{},"confidence":"high"}`;

export const AI_ANALYSIS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    action: {
      type: 'string',
      enum: [
        'play_song', 'play_artist', 'play_playlist', 'play_index',
        'set_play_mode', 'favorite', 'sleep_timer', 'cancel_sleep_timer',
        'query_sleep_timer', 'resume', 'next', 'previous', 'stop',
        'unknown', 'qa', 'device_control',
      ],
    },
    params: { type: 'object' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  },
  required: ['action', 'params', 'confidence'],
  additionalProperties: false,
} as const;

/** OpenAI / mlx-serve 的 response_format=json_schema 结构。 */
export const AI_RESPONSE_FORMAT = {
  type: 'json_schema',
  json_schema: {
    name: 'song_intent',
    strict: false,
    schema: AI_ANALYSIS_JSON_SCHEMA,
  },
} as const;
