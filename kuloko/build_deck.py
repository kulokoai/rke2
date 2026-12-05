import socket
s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
try:
	s.connect((socket.gethostname(), 22))
finally:
	s.close()

print("SSH reachable from terminal.")
