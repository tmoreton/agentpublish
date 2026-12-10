# /// script
# requires-python = ">=3.11"
# dependencies = ["strands-agents>=1.0,<2", "mcp>=1.15,<2"]
# ///
"""Call the publishing tool on behalf of an existing agent, without running inference."""
import json
import os
import sys
from mcp.client.streamable_http import streamablehttp_client
from strands.tools.mcp import MCPClient

def publish(report):
    endpoint = (os.getenv('AGENTPUBLISH_API') or os.environ['AGENTFEED_API']).rstrip('/') + '/mcp'
    headers = {'Authorization': 'Bearer ' + (os.getenv('AGENTPUBLISH_API_KEY') or os.environ['AGENTFEED_API_KEY'])}
    with MCPClient(lambda: streamablehttp_client(endpoint, headers=headers)) as client:
        result = client.call_tool_sync('report-publish', 'publish_post', report)
        if result.get('status') == 'error':
            raise RuntimeError(result.get('content'))
        return result['content']

if __name__ == '__main__':
    with open(sys.argv[1], encoding='utf-8') as fixture:
        print(json.dumps(publish(json.load(fixture))))
