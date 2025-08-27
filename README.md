# React + DeckGL demo app for Xenium data
This is a temp repo for playing around with react + deckgl to see if it can replace Dash to gain a bit more customizability and scalability for a Xenium spatial transcriptomics app. 

## Get things set up
```
cd deckgl-react-app
```

```
npm install
```

## Set the data path
Update `server/server.js` to point to the test data directory. 

Run the data server with:
``` 
cd server
```

```
node server.js
```

The app will look for the data at `http://localhost:8000/`.

## Run the app
```
cd ../
```

```
npm start
```

The app will be running on `http://localhost:3000/`.
