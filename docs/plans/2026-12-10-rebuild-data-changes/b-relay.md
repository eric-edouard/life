# B-RELAY data changes

None. The web relay's store (`relay.sqlite` on the `relay_data` volume) and the push relay (no store) keep their shape;
every new limit lives in memory and is gone on restart.
