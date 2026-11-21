#!/usr/bin/env bash
# Downloads real (logged-out) YouTube InnerTube responses into dev/fixtures/
# so the parser test and the preview harness run against current formats.
set -euo pipefail
cd "$(dirname "$0")/fixtures"
UA="Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36"
CV=$(curl -s -A "$UA" "https://www.youtube.com/?hl=en&gl=US" | grep -o '"INNERTUBE_CLIENT_VERSION":"[^"]*"' | head -1 | cut -d'"' -f4)
echo "client version: $CV"
CTX='{"client":{"clientName":"WEB","clientVersion":"'"$CV"'","hl":"en","gl":"US"}}'
call() {
  curl -s -A "$UA" -H "Content-Type: application/json" -H "X-Youtube-Client-Name: 1" \
    -H "X-Youtube-Client-Version: $CV" -H "Origin: https://www.youtube.com" \
    "https://www.youtube.com/youtubei/v1/$1?prettyPrint=false" -d "$2" -o "$3"
  echo "  $3 ($(wc -c < "$3" | tr -d ' ') bytes)"
}
call search '{"context":'"$CTX"',"query":"woodworking projects","params":"EgIQAQ%3D%3D"}' search.json
call search '{"context":'"$CTX"',"query":"space documentary","params":"EgIQAQ%3D%3D"}' search2.json
call next   '{"context":'"$CTX"',"videoId":"dQw4w9WgXcQ"}' next.json
call browse '{"context":'"$CTX"',"browseId":"UCBJycsmduvYEL83R_U4JriQ","params":"EgZ2aWRlb3PyBgQKAjoA"}' channel.json
call browse '{"context":'"$CTX"',"browseId":"UC-9-kyTW8ZkZNDHQJ6FgpwQ"}' hub_music.json
call browse '{"context":'"$CTX"',"browseId":"UCOpNcN46UbXVtpKMrmU4Abg"}' hub_gaming.json
call browse '{"context":'"$CTX"',"browseId":"UCEgdi0XIXXZ-qJOFPf4JSKw"}' hub_sports.json
call browse '{"context":'"$CTX"',"browseId":"UCtFRv9O2AHqOZjjynzrv-xg"}' hub_learning.json

# YouTube Music (WEB_REMIX client) for the Music tab
MV=1.20251110.01.00
music() {
  curl -s -A "$UA" -H "Content-Type: application/json" -H "X-Youtube-Client-Name: 67" \
    -H "X-Youtube-Client-Version: $MV" -H "Origin: https://www.youtube.com" \
    "https://www.youtube.com/youtubei/v1/browse?prettyPrint=false" \
    -d '{"context":{"client":{"clientName":"WEB_REMIX","clientVersion":"'"$MV"'","hl":"en","gl":"US"}},'"$1"'}' -o "$2"
  echo "  $2 ($(wc -c < "$2" | tr -d ' ') bytes)"
}
music '"browseId":"FEmusic_home"' m_home.json
music '"browseId":"FEmusic_charts","formData":{"selectedValues":["ZZ"]}' m_charts_zz.json
music '"browseId":"FEmusic_charts","formData":{"selectedValues":["US"]}' m_charts_us.json
music '"browseId":"FEmusic_new_releases"' m_new.json
music '"browseId":"FEmusic_moods_and_genres"' m_moods.json
PL=$(python3 -c "import json,re;s=open('m_charts_zz.json').read();print(re.search(r'\"(VLPL[\w-]+)\"',s).group(1))")
music '"browseId":"'"$PL"'"' m_chart_pl.json
HPL=$(python3 -c "import json,re;s=open('m_home.json').read();m=re.search(r'\"(VLRD[\w-]+)\"',s);print(m.group(1) if m else '')")
[ -n "$HPL" ] && music '"browseId":"'"$HPL"'"' m_playlist.json
ALB=$(python3 -c "import re;s=open('m_new.json').read();print(re.search(r'\"(MPREb_[\w-]+)\"',s).group(1))")
music '"browseId":"'"$ALB"'"' m_album.json
MP=$(python3 -c "import re;s=open('m_moods.json').read();print(re.search(r'\"params\":\"([^\"]+)\"',s).group(1))")
music '"browseId":"FEmusic_moods_and_genres_category","params":"'"$MP"'"' m_mood.json
