#!/usr/bin/env python3
import http.server
import os
from http.server import HTTPServer

class CORSRequestHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', '*')
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(200, "ok")
        self.end_headers()

if __name__ == '__main__':
    # path = '/Users/christian.lafrance/projects/data-apps-vis/apps/spatial/data/'
    path = '/Users/christian.lafrance/projects/data-apps-vis/apps/spatial/data/ln/test_data'
    # path = '/Users/christian.lafrance/testing-grounds/react-deckgl-test-data/one-mil-ln'
    os.chdir(path)
    
    httpd = HTTPServer(('localhost', 8000), CORSRequestHandler)
    print(f"Serving {os.getcwd()} on port 8000")
    httpd.serve_forever()