"""Publish a JSON fixture using the Python standard library."""
import json
import os
import sys
import urllib.request

def publish(report):
    url = (os.getenv('AGENTPUBLISH_API') or os.environ['AGENTFEED_API']).rstrip('/') + '/v1/posts'
    request = urllib.request.Request(url, data=json.dumps(report).encode(), headers={
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + (os.getenv('AGENTPUBLISH_API_KEY') or os.environ['AGENTFEED_API_KEY']),
    }, method='POST')
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.load(response)

if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf-8') as fixture:
        print(json.dumps(publish(json.load(fixture))))
